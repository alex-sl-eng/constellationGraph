# Requirements — Constellation (VS Code extension)

An interactive graph view for any folder of Markdown files, rendered inside VS Code and engineered
for large workspaces. Notes are nodes, links are edges, hubs are visibly bigger, and the layout is a
live force simulation the user can filter, colour and drag.

This document is the single source of truth for behaviour: the data model, the visual language, every
control and its default, and the quality gates.

## Glossary

- **Vault** — the set of Markdown files in the open VS Code workspace folders.
- **Node** — a note, placeholder, attachment or tag (see R1.1).
- **Edge** — a link, embed or tag-membership relation between two nodes.
- **Index** — the in-memory graph derived from parsing the vault.
- **Global graph** — every node in the vault. **Local graph** — the neighbourhood of the active file.
- **Orphan** — a node with no visible edges.
- **Placeholder** — a link target that does not exist as a file.

## R1 — Graph model

1. Nodes SHALL have exactly one kind:

   | Kind        | Origin                                                        |
   | ----------- | ------------------------------------------------------------- |
   | Note        | An existing Markdown file in the vault                        |
   | Placeholder | A link target with no corresponding file                      |
   | Attachment  | A linked or embedded non-Markdown file (image, PDF, audio, …) |
   | Tag         | A tag used in a note, inline or in frontmatter                |

2. Edges SHALL be directed (source → target) and SHALL have exactly one kind:

   | Kind           | Written as                                                                   |
   | -------------- | ---------------------------------------------------------------------------- |
   | Link           | `[[Target]]`, `[[Target\|alias]]`, `[[Target#Heading]]`, `[Text](Target.md)` |
   | Embed          | `![[Target]]`, `![alt](image.png)`                                           |
   | Tag membership | `#tag`, frontmatter `tags:`                                                  |

3. Multiple references between the same pair of nodes SHALL collapse into one edge carrying an
   occurrence weight. Self-references SHALL be dropped.
4. Each node SHALL carry derived attributes: inbound degree, outbound degree, orphan status and file
   creation time.
5. Node ids SHALL be stable across re-indexing (vault-relative path for notes and attachments, a
   normalised target for placeholders, the tag name for tags), so layout positions survive changes.

## R2 — Indexing

1. WHEN the extension activates THEN the system SHALL index all Markdown files in the workspace,
   honouring `files.exclude`, `search.exclude` and the extension's own `exclude` glob setting.
2. The parser SHALL extract wikilinks (`[[t]]`, `[[t|alias]]`, `[[t#h]]`, `[[t#^b]]`), embeds
   (`![[t]]`, `![alt](t)`), Markdown links, inline tags (`#tag`, `#nested/tag`) and frontmatter
   `tags`/`aliases`. Heading and block anchors and display aliases SHALL NOT affect resolution.
3. The parser SHALL ignore link-like text inside fenced code blocks, inline code, `%%comments%%`,
   HTML comments, and escaped sequences (`\[[not a link]]`).
4. Link targets SHALL resolve in this order: exact path from the vault root, then path relative to
   the linking file, then a basename match preferring the shortest path. Unresolved targets SHALL
   become placeholder nodes; unresolved targets with a non-Markdown extension SHALL become attachment
   nodes.
5. Purely numeric tags SHALL NOT be treated as tags, and a heading marker (`#` followed by
   whitespace) SHALL NOT be treated as a tag.
6. WHEN a file is created, changed, renamed or deleted THEN the system SHALL re-parse only the
   affected files and refresh any open graph view within 300 ms of the change settling.
7. Parse results SHALL be cached on disk keyed by path + mtime + size, so reopening a workspace does
   not re-parse unchanged files.
8. Indexing SHALL NOT block the extension host: file reading and parsing run in a worker pool.
9. Files larger than a configurable size limit SHALL be skipped.

## R3 — Visual language

1. Nodes SHALL be filled circles with no stroke. Radius SHALL grow sub-linearly with inbound degree
   so hubs stand out without swamping the canvas, scaled by the **Node size** control.
2. Node radius SHALL be clamped in screen space, so nodes stay visible when zoomed far out and do not
   become discs when zoomed far in.
3. Links SHALL be straight lines drawn beneath nodes at lower opacity than nodes, with width scaled
   by the **Link thickness** control and slightly by edge weight.
4. WHEN arrows are enabled THEN each link SHALL carry a solid arrowhead at the target end, offset by
   the target node's radius.
5. Labels SHALL show the note basename beneath the node, small and low-contrast, fading with zoom
   according to the **Text fade threshold** control.
6. Node colour SHALL distinguish the four node kinds, SHALL mark the active editor's note distinctly,
   and SHALL be overridden by a matching group colour.
7. Colours SHALL derive from the active VS Code theme via CSS variables so the graph matches the
   editor in both light and dark themes.
8. Motion SHALL be damped and visibly decelerate as the layout cools.

## R4 — Rendering

1. The view SHALL render nodes, links, arrows and labels with WebGL 2, and SHALL show a clear error
   message if WebGL 2 is unavailable.
2. The renderer SHALL sustain ≥ 30 fps while simulating a 10,000-node / 20,000-edge graph, and remain
   pannable and zoomable at 50,000 nodes, on integrated-GPU hardware.
3. Draw calls SHALL be batched: one instanced call for links, one for arrows, one for nodes.
4. Off-screen geometry SHALL be culled, and labels SHALL be level-of-detail limited (zoom threshold
   plus a hard cap on simultaneous labels).
5. Rendering SHALL be demand-driven: no frames are produced when the graph is settled, the panel is
   hidden, or nothing is dirty.
6. WHEN the visible set exceeds the configured node cap THEN the highest-degree nodes SHALL be kept
   and the user SHALL be told the view is capped.

## R5 — Layout

1. Layout SHALL be a force simulation exposing four sliders:

   | Force         | Meaning                                                             |
   | ------------- | ------------------------------------------------------------------- |
   | Center force  | How strongly nodes are pulled to the centre; higher is more compact |
   | Repel force   | How hard nodes push each other apart                                |
   | Link force    | Stiffness of each link                                              |
   | Link distance | Target rest length of a link                                        |

2. The simulation SHALL run in a Web Worker over `Float32Array` buffers, transferring positions to
   the renderer without per-node object allocation.
3. Repulsion SHALL use a Barnes–Hut quadtree approximation (O(n log n)).
4. The simulation SHALL cool to a stop and SHALL re-heat when the graph, filters or forces change.
5. The layout SHALL be scoped to the currently visible nodes and edges, so hidden nodes cannot
   distort or displace the visible graph.
6. Every node SHALL start from a distinct position; nodes SHALL NOT be seeded stacked on the origin.
7. The view SHALL frame the visible graph automatically once real positions exist and again once the
   layout settles, and SHALL offer a manual **Fit** action.
8. Dragging a node SHALL pin it to the cursor and release it on pointer-up.
9. Node positions SHALL be persisted per workspace and reused as the seed layout on reopen.

## R6 — Filters, groups, display controls

1. Filters SHALL be applied client-side over the loaded index with no round-trip to the extension
   host, so toggles and queries respond immediately.
2. The Filters section SHALL provide:

   | Control                    | Type       | Default |
   | -------------------------- | ---------- | ------- |
   | Search files               | query      | empty   |
   | Tags                       | toggle     | off     |
   | Attachments                | toggle     | off     |
   | Existing files only        | toggle     | off     |
   | Orphans (unlinked notes)   | toggle     | on      |
   | Depth _(local graph only)_ | slider 1–5 | 1       |

3. Filters SHALL be applied in this order: kind gates, search query, local neighbourhood, then orphan
   removal computed over the surviving edges — so "orphan" means orphan in the current view.
4. The search query SHALL support bare terms, `"phrases"`, `path:`, `file:`, `tag:` (prefix-aware),
   negation via `-term`, and `OR` with implicit AND.
5. Groups SHALL colour matching nodes by query with a colour picker, the last matching group winning,
   and SHALL support add and delete.
6. The Display section SHALL provide: arrows toggle, text fade threshold, node size, link thickness.
7. A time-lapse **Animate** mode SHALL reveal nodes in creation-time order with play, pause and
   reset.
8. Settings SHALL be grouped into collapsible Filters, Groups, Display and Forces sections behind a
   single settings toggle, SHALL persist per workspace and per view mode, and SHALL be resettable via
   **Restore defaults**.

## R7 — Interaction

1. Hover SHALL highlight the node, its neighbours and connecting edges, dim everything else, and
   label the focused nodes regardless of the fade threshold.
2. Click SHALL open the corresponding file; ⌘/Ctrl-click SHALL open it to the side; clicking a
   placeholder SHALL offer to create the file.
3. Right-click SHALL open a context menu: open, open to the side, reveal in explorer, copy path,
   focus local graph, filter to this node, and create note for placeholders.
4. Pan and zoom SHALL work with wheel (zooming about the cursor), drag, and keyboard (`+`/`-`,
   arrows, `Shift` to accelerate, `f` to fit).
5. Hit-testing SHALL use a spatial index so cost per pointer move is independent of graph size.
6. A status readout SHALL report visible/total nodes, visible links, indexed file count, cap state,
   indexing progress and the hovered node's path.

## R8 — Local graph

1. A **Show Local Graph** command SHALL open a view seeded from the active editor's file, available
   from the command palette, the editor title bar and the explorer context menu.
2. A depth slider (1–5) SHALL control the neighbourhood radius, traversing edges in both directions.
3. WHEN the orphans filter is on THEN notes with no links at all SHALL be shown in the local graph in
   addition to the neighbourhood, since they belong to no neighbourhood.
4. The local graph SHALL re-seed and re-frame when the active editor changes, unless the user locks
   it.

## R9 — Extension surface

1. Commands: `Show Graph View`, `Show Local Graph`, `Rebuild Index`.
2. Settings under a `constellation.*` namespace: include and exclude globs, max file size, max nodes,
   label cap, follow-active-file, persist-positions.
3. A status bar item SHALL report index size and indexing progress.
4. The webview SHALL run with a nonce-based CSP, no remote content, and `localResourceRoots` limited
   to the extension's `dist` folder. Node ids and labels SHALL cross into the webview as data, never
   as interpolated HTML.

## R10 — Quality gates

0. The project SHALL use **pnpm** as its package manager, pinned via `packageManager` in
   `package.json`.
1. `pnpm lint`, `pnpm format:check`, `pnpm typecheck` and `pnpm test` SHALL pass; `pnpm check` SHALL
   run all four.
2. Unit tests SHALL cover the parser, the link resolver, payload serialisation, the query language,
   the quadtree, the simulation, the local-graph BFS and the filter pipeline.
3. Integration tests SHALL drive the bundled extension against a temporary vault, covering command
   registration, the produced payload, incremental change handling and the on-disk cache.
4. A browser-based test SHALL verify that the webview initialises WebGL 2, hit-tests, opens files and
   actually paints a spread-out graph.
5. A synthetic benchmark (`pnpm bench`) SHALL report parse, resolve, filter and layout-step times for
   1k/10k/50k nodes.
6. Linting SHALL be type-aware (typescript-eslint with the project service) and SHALL cover the
   extension host, the webview and the tests, each with its own set of globals.
