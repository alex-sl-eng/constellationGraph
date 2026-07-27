# Handoff — Constellation (VS Code Markdown graph extension)

Session date: 2026-07-27. Project root: `/Users/aeng/workspace/constellationGraph/`
(renamed twice during the session: `graph` → `constellation-graph` → `constellationGraph`).

## What this project is

A VS Code extension that renders the Markdown files in a workspace as an interactive force-directed
graph — notes are nodes, links are edges, hubs are bigger. Built for large vaults: WebGL 2 rendering,
layout in a Web Worker, parsing in a `worker_threads` pool.

It was built spec-first. **Do not re-derive behaviour from this document** — the spec is authoritative:

- `.kiro/specs/knowledge-graph-view/requirements.md` — single source of truth: data model, visual
  language, every control and its default, quality gates. R1–R10.
- `.kiro/specs/knowledge-graph-view/design.md` — architecture, wire format, force model, thread
  protocol, render batches, filter order, toolchain, testing strategy.
- `.kiro/specs/knowledge-graph-view/tasks.md` — task breakdown, all checked off, each citing requirements.
- `README.md` — user-facing features, performance notes with measured numbers, dev and publish commands.

Note the spec directory is still named `knowledge-graph-view` (historical); its contents were renamed
to Constellation.

## Current state

Everything asked for in this session is complete and verified. Last full run of `pnpm check` exited 0:
lint clean, Prettier clean, typecheck clean, 51 tests → 49 pass / 0 fail / 2 skipped (the 2 skipped are
the opt-in browser tests). `pnpm vsix` packages at 10 files / 31.8 KB.

Commands: `pnpm build|watch|typecheck|lint|format|test|bench|check|vsix|publish:vsce|publish:ovsx|publish`.
Browser tests are opt-in: `KG_BROWSER_TEST=1 node --test test/webview.test.ts` (needs local Chrome).

**The project is not a git repository.** Nothing is committed. Consider `git init` early.

## Things the next session should know

### Blockers / open items

1. **`name` and `publisher` are both `ConstellationGraph`** (set by the user after the rename). VS Code
   marketplace conventions want a lowercase, hyphenated `name`; `vsce package` currently accepts it,
   but validate before publishing. `publisher` must be a publisher id you actually own.
2. **Publishing prerequisites** (documented in README → Publishing): register the Open VSX namespace,
   add a `repository` field and then drop `--allow-missing-repository` / `--baseContentUrl` /
   `--baseImagesUrl` from the `vsix` script, and bump `version` per release.
3. The `vsix` / `publish:*` scripts hardcode the filename `constellation-graph.vsix`, which no longer
   matches the package name. Harmless, but rename for consistency if it bothers you.
4. `test/.DS_Store` exists and is untracked noise.

### Environment gotchas discovered the hard way

- **pnpm 11 uses `allowBuilds` in `pnpm-workspace.yaml`**, not the widely-documented pnpm 10
  `onlyBuiltDependencies`. Without `allowBuilds: { esbuild: true }`, esbuild's install script is
  blocked, `pnpm install` exits non-zero, and every script that triggers an implicit install fails.
- **`timeout` does not exist on this macOS box.** Long commands need a background PID plus a
  `( sleep N; kill -9 $pid )` watchdog, or they hang the session.
- **Node 24 type stripping forbids TypeScript parameter properties.** Any module imported by
  `node --test` must declare fields explicitly (`constructor(n: number) { this.n = n }`).
- **`import.meta` is unavailable** because the project type-checks as CommonJS; tests resolve paths
  from `process.cwd()` instead.
- **Headless Chrome needs two passes.** `--dump-dom` runs the page but never composites, so WebGL
  readback is always 0; `--screenshot` composites but returns no DOM. Chrome also does not reliably
  exit, so the test resolves on the expected output (DOM match, or the PNG appearing) then SIGKILLs.

### Bugs fixed in this session (regression tests exist — do not reintroduce)

- **Nodes all stacked on the origin.** The webview always sends a full position buffer, so the
  simulation's phyllotaxis seeding was skipped and the view looked empty. `Simulation` now seeds any
  node still at `(0,0)`. Guarded by `test/webview.test.ts` "webview paints the graph" — reverting the
  fix drops painted samples from ~15k to 733.
- **Camera fitted before positions existed.** Framing now happens on the first worker tick and again
  on settle, via `pendingFit` / `refitOnSettle`.
- **Layout was vault-wide even in local mode.** `Simulation.setSubgraph()` scopes forces to the visible
  node/edge set; the quadtree takes an optional index list. Positions stay indexed by the full graph.
- **Orphans were invisible in the local graph.** An unlinked note is in nobody's neighbourhood; when the
  orphan filter is on they are now added on top of the BFS result (R8.3).

## Suggested skills for the next session

- **`diagnose`** — for any further rendering or layout bug. The two-pass Chrome harness in
  `test/webview.test.ts` plus `pnpm bench` are the instrumentation to reach for first.
- **`review`** — nothing has been reviewed by a second pass, and there are no commits yet. Reviewing
  against `.kiro/specs/knowledge-graph-view/requirements.md` would be the highest-value next step.
- **`tdd`** — for new features; the repo already has fast pure-module tests plus a bundled-extension
  integration harness (`test/support/vscodeMock.ts` mocks the `vscode` module) to extend.
- **`setup-pre-commit`** — lint, format and tests all exist and are fast; hooks would keep them honest.
- **`to-issues`** — to turn the open items above into tracked work.

## Natural next steps (not started)

- `git init`, first commit, then decide on a repository host (also unblocks the publish flags).
- Node position persistence exists but has no test; the `Animate` time-lapse has no test either.
- Renderer has no arrow-geometry or camera-transform unit tests; `camera.ts` and `renderer.ts` are the
  least-covered modules.
- Multi-root workspaces are handled by prefixing paths with the folder name; only lightly exercised.
