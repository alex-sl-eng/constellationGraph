# Constellation

An interactive graph view for Markdown workspaces, inside VS Code. Notes are nodes, links are edges,
hubs are bigger, and the layout is a live force simulation you can drag, filter and colour.

Built from a spec: `.kiro/specs/knowledge-graph-view/` holds the requirements, design and task
breakdown this implementation follows. The requirements document is the single source of truth for
behaviour — data model, visual language, every control and its default.

## Features

**Graph model** — wikilinks (`[[note]]`, `[[note|alias]]`, `[[note#heading]]`), embeds (`![[x]]`),
Markdown links, inline tags, frontmatter `tags`/`aliases`. Unresolved links become placeholder
nodes, non-Markdown targets become attachment nodes, tags become tag nodes. Links inside fenced or
inline code, `%%comments%%` and HTML comments are ignored. Resolution precedence is exact path →
path relative to the note → shortest unique basename.

**Filters** — search query, tags, attachments, existing-files-only, orphans (unlinked notes — on by
default, and honoured in the local graph too, where an unlinked note is in nobody's neighbourhood),
and a depth slider for the local graph. The query language supports `path:`, `file:`, `tag:`, `"phrases"`, `-negation` and
`OR`.

**Groups** — colour rules driven by the same query language; the last matching rule wins.

**Display** — arrows, text fade threshold, node size, link thickness, and an **Animate** time-lapse
that reveals notes in creation order.

**Forces** — center force, repel force, link force and link distance.

**Interaction** — hover highlights a node and its neighbours and dims the rest; click opens the note
(⌘/Ctrl-click opens to the side); right-click gives open / open to the side / reveal / copy path /
focus local graph / create note; drag pins a node to the cursor; wheel, drag, arrow keys, `+`/`-`
and `f` (fit) navigate.

**Local graph** — `Show Local Graph` seeds from the active editor and follows it as you move around.

## Commands and settings

| Command                           | Description                      |
| --------------------------------- | -------------------------------- |
| `Constellation: Show Graph View`  | Whole-workspace graph            |
| `Constellation: Show Local Graph` | Neighbourhood of the active note |
| `Constellation: Rebuild Index`    | Force a full re-parse            |

Settings live under `constellation.*`: `include`, `exclude`, `maxFileSizeKb`, `maxNodes`,
`labelCap`, `followActiveFile`, `persistPositions`. `files.exclude` and `search.exclude` are honoured
in addition to `constellation.exclude`.

## How it is made fast

Nothing heavy runs on a UI thread.

- **Parsing** happens in a `worker_threads` pool (stat + read + parse per job), with an mtime/size
  keyed cache in extension storage, so reopening a workspace re-parses nothing and a file save
  re-parses one file.
- **Layout** runs in a Web Worker: velocity-Verlet integration over `Float32Array`s with a
  Barnes–Hut quadtree for repulsion (`theta = 0.9`). Two position buffers ping-pong between worker
  and renderer by transfer, so a steady-state frame allocates and copies nothing. The simulation
  cools to a stop and re-heats only when the graph, filters or forces change.
- **Rendering** is WebGL 2 with three instanced draw calls (links, arrows, nodes). Circles and line
  quads are generated in the vertex shader; instance data is staged in renderer-owned arrays and
  uploaded with one `bufferSubData` per batch, only when something is dirty. Geometry outside the
  camera rect is skipped during the fill.
- **Labels** are a 2D overlay, walked in degree order, viewport-culled and capped (default 250), so
  text cost is bounded by the cap rather than by graph size.
- **Frames** are demand-driven: no `requestAnimationFrame` when the graph is settled, nothing is
  dirty, or the panel is hidden.
- **Filtering** runs client-side over dense typed arrays, so toggles and queries never round-trip to
  the extension host.
- **Hit-testing** uses a uniform grid rebuilt in O(n) per position update; pointer queries touch a
  3×3 cell neighbourhood.

### Measured on an M-series laptop (`pnpm bench`)

| Vault                              | Parse | Resolve | Serialize | Filter | Layout tick |
| ---------------------------------- | ----- | ------- | --------- | ------ | ----------- |
| 1k notes (3.5k nodes / 6.5k edges) | 3 ms  | 6 ms    | 0.7 ms    | 0.6 ms | 2.7 ms      |
| 10k notes (31k nodes / 65k edges)  | 17 ms | 51 ms   | 2.3 ms    | 1.4 ms | 31 ms       |
| 50k notes (71k nodes / 326k edges) | 71 ms | 268 ms  | 9 ms      | 15 ms  | 84 ms       |

Layout only: 10k nodes / 20k edges → **6.7 ms per tick (149 ticks/s)**; 50k nodes / 100k edges →
39 ms per tick. Layout ticks happen on the worker thread, so the render thread stays free even when
a tick is slower than a frame.

## Development

This project uses **pnpm** (see `packageManager` in `package.json`; `corepack enable` will pick up
the right version automatically).

```bash
pnpm install
pnpm build           # or: pnpm watch
pnpm lint            # ESLint, type-aware (typescript-eslint)
pnpm format          # Prettier write  (pnpm format:check to verify)
pnpm typecheck
pnpm test            # unit + host integration tests
pnpm check           # lint + format check + typecheck + tests
pnpm bench
KG_BROWSER_TEST=1 node --test test/webview.test.ts   # optional: renders the webview in headless Chrome
```

`pnpm-workspace.yaml` allows esbuild's install script to run — pnpm blocks dependency build scripts
by default, and esbuild needs its to fetch the platform binary.

Press `F5` in VS Code (or run `pnpm vsix` and install the packaged extension) to try it in an
Extension Development Host.

### Publishing

```bash
pnpm vsix            # build dist/ and package constellation-graph.vsix
pnpm publish:vsce    # VS Code Marketplace   (needs VSCE_PAT)
pnpm publish:ovsx    # Open VSX Registry     (needs OVSX_PAT)
pnpm publish         # package, then both registries
```

Both publish steps upload the already-built `constellation-graph.vsix` via `--packagePath`, so the
artefact you tested is the artefact that ships. Tokens are read from the environment (`VSCE_PAT`,
`OVSX_PAT`) or can be passed with `-p <token>`.

Before the first publish:

- Set `publisher` in `package.json` to your real publisher id — it is currently `local`, which the
  Marketplace will reject. Create one via `vsce create-publisher` or the Marketplace management page,
  and register the same namespace on Open VSX (`ovsx create-namespace <publisher>`).
- Add a `repository` field, then drop the `--allow-missing-repository`, `--baseContentUrl` and
  `--baseImagesUrl` flags from the `vsix` script; both tools will infer README links from the repo.
- Bump `version` (e.g. `pnpm dlx @vscode/vsce version minor`) — republishing the same version fails.
  Add `--skip-duplicate` to the Open VSX step if you want re-runs to be idempotent.

### Tests

- Unit: parser, link resolver, payload/CSR serialisation, query language, quadtree accuracy against
  exact n-body, simulation convergence, filter pipeline.
- Integration: the _bundled_ extension is driven against a temporary vault with a mocked `vscode`
  module — real worker pool, real watcher batch, real cache file, real webview messages and CSP.
- Browser (opt-in, needs a local Chrome): two headless passes over `dist/webview.js`. A `--dump-dom`
  pass checks WebGL 2 initialises, no errors are raised, hover hit-tests, clicking a node posts an
  `open` message and the settings panel builds; a `--screenshot` pass decodes the PNG and asserts the
  graph actually painted and is spread across the canvas. The second pass is the regression guard for
  the "nodes all stacked on the origin" bug — reintroducing it drops painted samples from ~15k to 733.

## Security

The webview runs with a nonce-based CSP, `default-src 'none'`, no network access and
`localResourceRoots` limited to `dist/`. Node ids and labels cross the bridge as data, never as
interpolated HTML. The layout worker is loaded from a blob URL built from the bundled worker script.
