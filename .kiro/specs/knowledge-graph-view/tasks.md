# Tasks — Constellation

- [x] 1. Scaffold: package.json (commands, settings, activation), tsconfig, esbuild build for
      extension + webview + sim worker + parse worker, .vscodeignore, README. _R9_
- [x] 2. Core model and pure logic
  - [x] 2.1 `graph/types.ts` — node/edge kinds, ParsedFile, GraphModel, GraphPayload. _R1_
  - [x] 2.2 `graph/parser.ts` — code-aware scanner for wikilinks/embeds/md-links/tags/frontmatter. _R2.2 R2.3 R2.5_
  - [x] 2.3 `graph/resolver.ts` — link resolution precedence, placeholders, attachments, tags. _R2.4 R1.1 R1.2_
  - [x] 2.4 `graph/serialize.ts` — GraphModel → typed-array payload + CSR adjacency. _R4.3_
  - [x] 2.5 `shared/query.ts` — search query parser/predicate. _R6.4_
  - [x] 2.6 Tests for 2.2–2.5. _R10.2_
- [x] 3. Indexing infrastructure
  - [x] 3.1 `graph/parseWorker.ts` + `graph/parsePool.ts` — worker_threads pool. _R2.8_
  - [x] 3.2 `vault/scanner.ts` — discovery honouring excludes. _R2.1_
  - [x] 3.3 `graph/indexer.ts` — mtime cache, initial index, incremental re-parse, events. _R2.6 R2.7_
  - [x] 3.4 `vault/watcher.ts` — debounced create/change/delete/rename. _R2.6_
- [x] 4. Webview plumbing
  - [x] 4.1 `view/graphPanel.ts` — panel lifecycle, CSP+nonce, message bus, settings/positions
        persistence, open-file/create-file/context-menu handling, follow active editor. _R7.2 R7.3 R8.4 R9.4 R10.3_
  - [x] 4.2 `extension.ts` — commands, status bar, wiring. _R9.1 R9.3_
- [x] 5. Layout worker
  - [x] 5.1 `webview/quadtree.ts` — Barnes–Hut build + apply. _R5.3_
  - [x] 5.2 `webview/simulation.ts` — pure force core over typed arrays. _R5.1 R5.4 R5.6_
  - [x] 5.3 `webview/sim.worker.ts` — double-buffered protocol. _R5.2_
  - [x] 5.4 Tests for quadtree + simulation convergence. _R10.2_
- [x] 6. Renderer
  - [x] 6.1 `webview/camera.ts` — transforms, culling rect, zoom-about-cursor. _R7.4 R5.7_
  - [x] 6.2 `webview/renderer.ts` — 3 instanced WebGL2 batches, DPR, resize, culling fill. _R4.1–R4.4 R3.1–R3.4_
  - [x] 6.3 `webview/labels.ts` — overlay labels with LOD + cap. _R4.4 R3.5_
  - [x] 6.4 `webview/hittest.ts` — uniform grid. _R7.5_
- [x] 7. App + UI
  - [x] 7.1 `webview/filter.ts` (+ tests) — visibility masks, local BFS, orphan-after-filter, cap. _R6.1 R6.3 R8.2 R8.3_
  - [x] 7.2 `webview/ui.ts` — settings panel: filters, groups, display, forces, depth, restore
        defaults, collapsible sections, theme-driven colours. _R6 R3.7 R8_
  - [x] 7.3 `webview/main.ts` — state, dirty-driven frame loop, hover/click/drag/context menu,
        time-lapse animation, position seeding/persistence. _R4.5 R5.8 R5.9 R6.7 R7.1_
- [x] 8. Quality
  - [x] 8.1 `bench/bench.ts` synthetic 1k/10k/50k benchmark. _R10.5_
  - [x] 8.2 pnpm as package manager (pinned `packageManager`, `allowBuilds` for esbuild). _R10.0_
  - [x] 8.3 ESLint 9 flat config (type-aware) + Prettier, per-area globals, `pnpm check`
        aggregate. _R10.6_
  - [x] 8.4 typecheck + lint + format + tests + package all green; README with perf notes. _R10.1_
