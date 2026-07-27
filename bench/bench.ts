import { parseMarkdown } from "../src/graph/parser.ts";
import { buildGraph } from "../src/graph/resolver.ts";
import { buildAdjacency, serializeGraph } from "../src/graph/serialize.ts";
import { computeVisibility } from "../src/webview/filter.ts";
import { Simulation } from "../src/webview/simulation.ts";
import { DEFAULT_SETTINGS } from "../src/shared/settings.ts";

/**
 * Synthetic vault benchmark: parse → resolve → serialize → filter → simulate.
 * Run with `npm run bench`.
 */

const SIZES = [1_000, 10_000, 50_000];

function synthesise(n: number): { path: string; text: string }[] {
  const files: { path: string; text: string }[] = [];
  let seed = 1;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

  for (let i = 0; i < n; i++) {
    const links: string[] = [];
    const degree = 1 + Math.floor(rand() * 4);
    for (let k = 0; k < degree; k++) {
      links.push(`[[folder${Math.floor(rand() * 20)}/Note${Math.floor(rand() * n)}]]`);
    }
    files.push({
      path: `folder${i % 20}/Note${i}.md`,
      text: `---\ntags: [t${i % 50}, area/${i % 7}]\n---\n# Note ${i}\n\nBody with ${links.join(
        " ",
      )} and #inline${i % 30} plus \`[[code]]\` and an ![[image${i % 9}.png]].\n`,
    });
  }
  return files;
}

function time<T>(label: string, run: () => T): T {
  const started = performance.now();
  const value = run();
  const ms = performance.now() - started;
  console.log(`  ${label.padEnd(22)} ${ms.toFixed(1).padStart(8)} ms`);
  return value;
}

for (const n of SIZES) {
  console.log(`\n${n.toLocaleString()} notes`);
  const files = synthesise(n);

  const parsed = time("parse", () =>
    files.map((f) =>
      parseMarkdown({ path: f.path, text: f.text, mtime: 0, ctime: 0, size: f.text.length }),
    ),
  );
  const model = time("resolve", () => buildGraph(parsed));
  const payload = time("serialize", () => serializeGraph(model));
  const adjacency = time("adjacency", () =>
    buildAdjacency(payload.n, payload.edgeSrc, payload.edgeDst),
  );
  const visibility = time("filter", () =>
    computeVisibility({
      payload,
      adjacency,
      settings: DEFAULT_SETTINGS,
      mode: "global",
      seedIndex: undefined,
      maxNodes: 1_000_000,
    }),
  );

  const sim = new Simulation(payload.n, payload.edgeSrc, payload.edgeDst);
  sim.step(); // warm up the quadtree arrays
  const ticks = 20;
  const started = performance.now();
  for (let i = 0; i < ticks; i++) sim.step();
  const perTick = (performance.now() - started) / ticks;

  console.log(
    `  ${"layout tick".padEnd(22)} ${perTick.toFixed(2).padStart(8)} ms  (${(
      1000 / perTick
    ).toFixed(0)} ticks/s)`,
  );
  console.log(
    `  → ${payload.n.toLocaleString()} nodes, ${payload.m.toLocaleString()} edges, ` +
      `${visibility.visibleNodes.length.toLocaleString()} visible`,
  );
}

// Layout-only timings against the sizes quoted in the requirements (nodes, 2 edges per node).
console.log("\nlayout only");
for (const n of [1_000, 10_000, 50_000]) {
  const m = n * 2;
  const src = new Uint32Array(m);
  const dst = new Uint32Array(m);
  let seed = 9;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let e = 0; e < m; e++) {
    src[e] = Math.floor(rand() * n);
    dst[e] = Math.floor(rand() * n);
  }
  const sim = new Simulation(n, src, dst);
  sim.step();
  const ticks = 15;
  const started = performance.now();
  for (let i = 0; i < ticks; i++) sim.step();
  const perTick = (performance.now() - started) / ticks;
  console.log(
    `  ${`${n.toLocaleString()} nodes / ${m.toLocaleString()} edges`.padEnd(28)} ` +
      `${perTick.toFixed(2).padStart(7)} ms/tick  (${(1000 / perTick).toFixed(0)} ticks/s)`,
  );
}
