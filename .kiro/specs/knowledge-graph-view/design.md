# Design — Constellation

## 1. Architecture

```
┌──────────────────────── extension host (node) ────────────────────────┐
│  extension.ts        commands, status bar, lifecycle                  │
│  vault/scanner.ts    file discovery (workspace.findFiles + excludes)  │
│  vault/watcher.ts    debounced FileSystemWatcher → dirty set          │
│  graph/parser.ts     pure: markdown text → ParsedFile                 │
│  graph/resolver.ts   pure: ParsedFile[] → GraphModel (nodes+edges)    │
│  graph/indexer.ts    orchestration + mtime cache + worker pool        │
│  graph/parsePool.ts  worker_threads pool (N = cpus-1, max 4)          │
│  graph/serialize.ts  GraphModel → GraphPayload (typed arrays)         │
│  view/graphPanel.ts  webview lifecycle, CSP, message bus, persistence │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ postMessage (payload: typed arrays)
┌───────────────────────────────▼──── webview (browser) ────────────────┐
│  main.ts        app wiring, state, dirty-flag render loop             │
│  filter.ts      pure: payload + settings → visible node/edge masks    │
│  query.ts       pure: search query → predicate  (shared with host)    │
│  camera.ts      pan/zoom, world↔screen, culling rect                  │
│  renderer.ts    WebGL2: 3 instanced batches (links, arrows, nodes)    │
│  labels.ts      2D overlay canvas, LOD + hard cap                     │
│  hittest.ts     uniform spatial grid over live positions              │
│  ui.ts          settings panel (filters/groups/display/forces)        │
│  sim.worker.ts  force simulation over Float32Array + quadtree.ts      │
└───────────────────────────────────────────────────────────────────────┘
```

Boundary rule: everything CPU-heavy is off the two UI threads (extension host main thread and the
webview main thread). Parsing → `worker_threads`. Layout → `Worker`. Rendering → GPU.

## 2. Data model

```ts
type NodeKind = 0 /*note*/ | 1 /*placeholder*/ | 2 /*attachment*/ | 3 /*tag*/;
type EdgeKind = 0 /*link*/ | 1 /*embed*/ | 2 /*tag*/;

interface GraphPayload {
  version: number;
  ids: string[]; // node id: vault-relative path, or "tag:name"
  labels: string[]; // display label (basename / tag name)
  kinds: Uint8Array; // NodeKind per node
  inDeg: Uint32Array;
  outDeg: Uint32Array;
  ctime: Float64Array; // for time-lapse
  tagBits: Uint32Array[]; // per-node tag id list, flattened (offsets + data)
  edgeSrc: Uint32Array;
  edgeDst: Uint32Array;
  edgeKind: Uint8Array;
  edgeWeight: Uint16Array;
}
```

Indices are dense integers, so every hot path (filter, layout, render, hit-test) is a typed-array
scan with no pointer chasing and no per-node allocation. Strings cross the bridge exactly once.

Adjacency for local-graph BFS and hover highlight is a CSR (compressed sparse row) structure built
once per payload: `offsets: Uint32Array(n+1)`, `neighbours: Uint32Array(2m)`.

## 3. Parsing and resolution

`parser.ts` is a single-pass scanner over the file text; it tracks fenced-code and inline-code state
so link-like text inside code is skipped, and it handles YAML frontmatter for `tags`/`aliases`.
It returns raw _unresolved_ references plus tags and outputs no graph structure — that keeps it pure
and trivially testable, and lets it run inside a worker with no shared state.

`resolver.ts` builds three lookup maps (exact path, path-without-extension, basename→paths) and
resolves each reference with the precedence required by R2.4: vault-root exact → relative to source
→ unique basename → placeholder. Ambiguous basenames pick the shortest path.

## 4. Incremental indexing

- Initial pass: scan → for each file, look up `cache[path]` by `{mtime,size}`; on hit reuse the
  cached `ParsedFile`, on miss dispatch to the parse pool. Cache lives in
  `context.storageUri/index-cache.json`, written debounced.
- Change: watcher collects dirty paths, debounce 250 ms, re-parse only those, then re-run resolution
  (resolution is O(refs) and cheap) and send a fresh payload. Payload rebuilds are cheap because
  they are typed-array fills; sending a whole payload is simpler and faster than diffing, and the
  webview preserves positions by node id across payloads.

## 5. Force simulation

Velocity-Verlet integrator over `Float32Array` `x, y, vx, vy`:

- **repel** — Barnes–Hut quadtree, `theta = 0.9`, charge `-repel * 40`, rebuilt each tick.
- **link** — spring per edge toward `linkDistance`, stiffness scaled by
  `1 / min(deg(src), deg(dst))` (d3-force's bias, keeps hubs stable).
- **center** — pull toward the origin proportional to `centerForce`.
- Cooling: `alpha += (alphaTarget - alpha) * alphaDecay`, `alphaDecay = 1 - 0.001^(1/300)`,
  `velocityDecay = 0.4`; stop when `alpha < 0.001`.
- Pinned nodes (drag / user pin) have their position forced and velocity zeroed.

Thread protocol, double-buffered to avoid allocation and copies:

```
main → worker: {type:'init', n, edgeSrc, edgeDst, positions}   (transferred)
main → worker: {type:'params'|'pin'|'reheat'|'stop'|'buffer'}
worker → main: {type:'tick', positions, alpha}                 (transferred)
main → worker: {type:'buffer', positions}                      (returned for reuse)
```

The worker holds two position buffers and always has one in hand, so it never blocks on the main
thread and never allocates per frame.

## 6. Rendering

WebGL 2, one program per batch, all instanced (`ANGLE_instanced_arrays` is core in WebGL 2):

| Batch  | Geometry      | Per-instance attributes                | Notes                                                                                          |
| ------ | ------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| links  | unit quad     | `a`, `b`, `width`, `color`, `alpha`    | quad is extruded along the segment normal in the vertex shader → correct thickness at any zoom |
| arrows | unit triangle | `pos`, `dir`, `size`, `color`, `alpha` | drawn only when Arrows is on                                                                   |
| nodes  | unit quad     | `pos`, `radius`, `color`, `alpha`      | circle via SDF + `smoothstep` AA in the fragment shader                                        |

- Instance buffers are pre-allocated to the visible-set capacity and re-filled with
  `bufferSubData`; they are only re-filled when positions or styles are dirty.
- Camera is a single `mat3`-equivalent uniform (`scale`, `translate`) — zooming/panning a settled
  graph re-uses the existing buffers and costs 3 draw calls.
- Culling: nodes/edges outside the camera rect (padded) are skipped during buffer fill.
- Labels are drawn on a 2D canvas overlay stacked above the GL canvas: sorted by degree, filtered by
  the text-fade threshold against the current zoom, capped at `labelCap` (default 250). This avoids
  a glyph-atlas implementation while keeping text crisp at any zoom, and its cost is bounded by the
  cap rather than by node count.
- Device-pixel-ratio aware, resize via `ResizeObserver`.
- Frame loop is dirty-driven: `requestAnimationFrame` is only scheduled while
  `simulationRunning || cameraDirty || styleDirty || animating`, and is suspended entirely when the
  webview is hidden.

## 7. Filtering

`filter.ts` produces `nodeVisible: Uint8Array` and `edgeVisible: Uint8Array`:

1. kind gates (tags/attachments/existing-only),
2. search predicate,
3. local-graph BFS mask when in local mode,
4. orphan gate — computed _after_ the above, over the surviving edges, so orphan means "orphan in
   the current view" (R6.3),
5. `maxNodes` guard: if the visible set exceeds the cap, keep the highest-degree nodes.

Group colours resolve per visible node, last matching group winning.

## 8. Persistence

- Settings: `context.workspaceState` under `graphSettings`, saved debounced on change.
- Positions: `context.workspaceState` under `graphPositions` as `{id: [x, y]}`, capped at 20k
  entries and saved on panel dispose / settle.

## 9. Security

- `enableScripts: true`, `localResourceRoots: [dist]`, nonce-based CSP, `img-src` limited to
  `data:` and the extension origin, no `connect-src`. No network access, no user content evaluated
  as script. Node ids are never interpolated into HTML — they cross as JSON data only.

## 10. Toolchain

- **pnpm** (pinned by `packageManager`). `pnpm-workspace.yaml` carries project settings, including
  `allowBuilds: { esbuild: true }` — pnpm blocks dependency install scripts by default and esbuild
  needs its own to fetch the platform binary.
- **esbuild** bundles five targets (extension, parse worker, webview, layout worker, stylesheet);
  `tsc --noEmit` is the type gate, so the bundler never type-checks.
- **ESLint 9** flat config with type-aware `typescript-eslint`, plus **Prettier** wired in through
  `eslint-config-prettier`. Node and browser globals are declared per directory rather than
  repo-wide, so webview code cannot accidentally reach for `process` and host code cannot reach for
  `window`.
- `pnpm check` = lint + format check + typecheck + tests.

## 11. Testing strategy

- Pure modules (`parser`, `resolver`, `query`, `filter`, `quadtree`, `csr`, `simulation core`) are
  imported directly by `node --test` using Node 24's native TypeScript type-stripping, so tests need
  no build step and no test framework dependency. Type stripping forbids TypeScript parameter
  properties, so modules under test declare their fields explicitly.
- `bench/bench.ts` generates synthetic vaults (1k/10k/50k) and reports parse, resolve, payload and
  simulation-step timings.
