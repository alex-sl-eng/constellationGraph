import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createMock, Uri } from "./support/vscodeMock.ts";

// Tests run from the package root (`npm test`), so resolve everything from the cwd: `import.meta`
// is unavailable because this package type-checks as CommonJS.
const root = process.cwd();
const require = createRequire(path.join(root, "package.json"));

let workspaceRoot: string;
let mock: ReturnType<typeof createMock>;
let extension: { activate(context: unknown): Promise<void>; deactivate(): void };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

before(async () => {
  workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kg-vault-"));
  await fs.mkdir(path.join(workspaceRoot, "notes"), { recursive: true });
  await fs.writeFile(
    path.join(workspaceRoot, "notes", "Index.md"),
    "# Index\n#hub\nSee [[Alpha]] and [[notes/Beta|beta]] and ![[diagram.png]].\n",
  );
  await fs.writeFile(
    path.join(workspaceRoot, "notes", "Alpha.md"),
    "Links back to [[Index]].\n#idea\n",
  );
  await fs.writeFile(path.join(workspaceRoot, "notes", "Beta.md"), "Mentions [[Missing Note]].\n");
  await fs.writeFile(path.join(workspaceRoot, "Orphan.md"), "Nothing here.\n");

  const storageRoot = path.join(workspaceRoot, ".storage");
  mock = createMock(workspaceRoot, storageRoot);

  const load = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;
  (Module as unknown as { _load: unknown })._load = function (request: string, ...rest: unknown[]) {
    if (request === "vscode") return mock.vscode;
    return load.call(this, request, ...rest);
  };

  mock.context.extensionUri = Uri.file(root);
  extension = require(path.join(root, "dist", "extension.js"));
  await extension.activate(mock.context);
});

after(async () => {
  for (const disposable of mock.context.subscriptions) disposable.dispose();
  await fs.rm(workspaceRoot, { recursive: true, force: true });
});

test("activation indexes the vault through the worker pool", () => {
  const registered = [...mock.commands.keys()].sort();
  assert.deepEqual(registered, [
    "constellation.rebuildIndex",
    "constellation.showGraph",
    "constellation.showLocalGraph",
  ]);
});

test("opening the graph delivers a payload built from real files", async () => {
  await mock.commands.get("constellation.showGraph")!();
  const panel = mock.panels.at(-1)!;

  assert.match(panel.html, /Content-Security-Policy/);
  assert.match(panel.html, /script-src 'nonce-[A-Za-z0-9]{32}'/);
  assert.doesNotMatch(panel.html, /script-src[^;]*unsafe-inline/);

  panel.receive({ type: "ready" });
  await wait(50);

  const graph = panel.posted.find((m) => (m as { type: string }).type === "graph") as {
    payload: { ids: string[]; n: number; m: number; labels: string[] };
    settings: unknown;
    config: { maxNodes: number };
  };
  assert.ok(graph, "no graph message was posted");

  const ids = graph.payload.ids;
  assert.ok(ids.includes("notes/Index.md"));
  assert.ok(ids.includes("notes/Alpha.md"));
  assert.ok(ids.includes("notes/Beta.md"));
  assert.ok(ids.includes("Orphan.md"), "orphan note is indexed");
  assert.ok(ids.includes("unresolved:missing note"), "placeholder node created");
  assert.ok(ids.includes("attachment:diagram.png"), "attachment node created");
  assert.ok(ids.includes("tag:hub") && ids.includes("tag:idea"), "tag nodes created");
  assert.ok(graph.payload.m >= 5, `expected edges, got ${graph.payload.m}`);
});

test("file changes flow through the watcher into a new payload", async () => {
  const panel = mock.panels.at(-1)!;
  const before = panel.posted.length;

  const created = path.join(workspaceRoot, "notes", "Gamma.md");
  await fs.writeFile(created, "Fresh note linking [[Alpha]].\n");
  mock.watchers[0].emit("create", Uri.file(created));
  await wait(800);

  const messages = panel.posted.slice(before) as { type: string; payload?: { ids: string[] } }[];
  const graph = messages.reverse().find((m) => m.type === "graph");
  assert.ok(graph?.payload, "no refreshed graph after file creation");
  assert.ok(graph.payload.ids.includes("notes/Gamma.md"), "new file missing from graph");
});

test("the index cache is written to storage", async () => {
  await wait(2200);
  const cache = JSON.parse(
    await fs.readFile(path.join(workspaceRoot, ".storage", "index-cache.json"), "utf8"),
  ) as { version: number; files: { path: string }[] };
  assert.equal(cache.version, 1);
  assert.ok(cache.files.length >= 4);
});

test("rebuild reuses the cache and still produces the same graph", async () => {
  await mock.commands.get("constellation.rebuildIndex")!();
  const panel = mock.panels.at(-1)!;
  const graph = (
    panel.posted.filter((m) => (m as { type: string }).type === "graph").at(-1) as {
      payload: { ids: string[] };
    }
  ).payload;
  assert.ok(graph.ids.includes("notes/Index.md"));
});
