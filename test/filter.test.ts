import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown } from "../src/graph/parser.ts";
import { buildGraph } from "../src/graph/resolver.ts";
import { buildAdjacency, serializeGraph } from "../src/graph/serialize.ts";
import { computeVisibility } from "../src/webview/filter.ts";
import { DEFAULT_SETTINGS, type GraphSettings } from "../src/shared/settings.ts";
import type { GraphMode } from "../src/shared/protocol.ts";

const file = (path: string, text: string) =>
  parseMarkdown({ path, text, mtime: 1, ctime: 1, size: text.length });

function fixture() {
  const model = buildGraph([
    file("A.md", "[[B]] #topic ![[img.png]]"),
    file("B.md", "[[C]]"),
    file("C.md", ""),
    file("Lonely.md", ""),
    file("Ghosted.md", "[[Nowhere]]"),
  ]);
  const payload = serializeGraph(model);
  return {
    model,
    payload,
    adjacency: buildAdjacency(payload.n, payload.edgeSrc, payload.edgeDst),
  };
}

function run(
  overrides: Partial<GraphSettings["filters"]>,
  options: { mode?: GraphMode; seed?: string; maxNodes?: number } = {},
) {
  const { payload, adjacency, model } = fixture();
  const settings: GraphSettings = {
    ...DEFAULT_SETTINGS,
    filters: { ...DEFAULT_SETTINGS.filters, ...overrides },
  };
  const result = computeVisibility({
    payload,
    adjacency,
    settings,
    mode: options.mode ?? "global",
    seedIndex: options.seed ? model.index.get(options.seed) : undefined,
    maxNodes: options.maxNodes ?? 10000,
  });
  const ids = Array.from(result.visibleNodes, (i) => payload.ids[i]).sort();
  return { ids, result, payload, model };
}

test("hides tags, attachments and placeholders by default settings", () => {
  const { ids } = run({});
  assert.deepEqual(ids, ["A.md", "B.md", "C.md", "Ghosted.md", "Lonely.md", "unresolved:nowhere"]);
});

test("existingOnly drops placeholders", () => {
  const { ids } = run({ existingOnly: true });
  assert.equal(ids.includes("unresolved:nowhere"), false);
});

test("tags and attachments toggles add their nodes", () => {
  const { ids } = run({ showTags: true, showAttachments: true });
  assert.equal(ids.includes("tag:topic"), true);
  assert.equal(ids.includes("attachment:img.png"), true);
});

test("orphans toggle is evaluated after other filters", () => {
  const { ids } = run({ showOrphans: false });
  assert.equal(ids.includes("Lonely.md"), false);
  assert.equal(ids.includes("A.md"), true);
});

test("search query narrows the graph", () => {
  const { ids } = run({ search: "file:A" });
  assert.deepEqual(ids, ["A.md"]);
});

test("local mode keeps the depth-limited neighbourhood", () => {
  const depth1 = run({ depth: 1, showOrphans: false }, { mode: "local", seed: "A.md" });
  assert.deepEqual(depth1.ids, ["A.md", "B.md"]);
  const depth2 = run({ depth: 2, showOrphans: false }, { mode: "local", seed: "A.md" });
  assert.deepEqual(depth2.ids, ["A.md", "B.md", "C.md"]);
});

test("local mode still shows unlinked notes when orphans are on", () => {
  // Lonely.md has no links at all, so it is in nobody's neighbourhood.
  const withOrphans = run({ depth: 1, showOrphans: true }, { mode: "local", seed: "A.md" });
  assert.equal(withOrphans.ids.includes("Lonely.md"), true);
  assert.equal(withOrphans.ids.includes("A.md"), true);
  // A note that is linked but out of range stays hidden — depth still means something.
  assert.equal(withOrphans.ids.includes("C.md"), false);
});

test("edges are visible only when both endpoints are", () => {
  const { result, payload } = run({ search: "file:A" });
  assert.equal(result.visibleEdges.length, 0);
  assert.equal(result.edgeVisible.length, payload.m);
});

test("node cap keeps the highest-degree nodes", () => {
  const { ids, result } = run({}, { maxNodes: 2 });
  assert.equal(result.capped, true);
  assert.equal(ids.length, 2);
  assert.equal(ids.includes("B.md"), true);
});

test("groups colour matching nodes with the last rule winning", () => {
  const { payload, adjacency, model } = fixture();
  const settings: GraphSettings = {
    ...DEFAULT_SETTINGS,
    groups: [
      { query: "path:A", color: "#f00" },
      { query: "file:A", color: "#0f0" },
    ],
  };
  const result = computeVisibility({
    payload,
    adjacency,
    settings,
    mode: "global",
    seedIndex: undefined,
    maxNodes: 1000,
  });
  assert.equal(result.group[model.index.get("A.md")!], 1);
  assert.equal(result.group[model.index.get("C.md")!], -1);
});
