import { NodeKind, type Adjacency, type GraphPayload } from "../graph/types.ts";
import { compileQuery, type QueryTarget } from "../shared/query.ts";
import type { GraphMode } from "../shared/protocol.ts";
import type { GraphSettings } from "../shared/settings.ts";

export interface FilterInput {
  payload: GraphPayload;
  adjacency: Adjacency;
  settings: GraphSettings;
  mode: GraphMode;
  seedIndex: number | undefined;
  maxNodes: number;
}

export interface FilterResult {
  nodeVisible: Uint8Array;
  edgeVisible: Uint8Array;
  /** Compact list of visible node indices, in payload order. */
  visibleNodes: Uint32Array;
  visibleEdges: Uint32Array;
  /** Group rule index per node, or -1. */
  group: Int32Array;
  capped: boolean;
}

/**
 * Applies filters in Obsidian's order: kind gates, then the search query, then the local-graph
 * neighbourhood, then orphan removal *over the surviving edges* (so "orphan" means orphan in the
 * current view), then a hard node cap that keeps the highest-degree nodes.
 */
export function computeVisibility(input: FilterInput): FilterResult {
  const { payload, adjacency, settings, mode, seedIndex, maxNodes } = input;
  const { n, m } = payload;
  const f = settings.filters;

  const nodeVisible = new Uint8Array(n);
  const edgeVisible = new Uint8Array(m);
  const group = new Int32Array(n).fill(-1);

  const predicate = compileQuery(f.search);
  const target: QueryTarget = { path: "", name: "", tags: [] };
  const groupPredicates = settings.groups.map((rule) => compileQuery(rule.query));
  const hasQuery = f.search.trim().length > 0;

  for (let i = 0; i < n; i++) {
    const kind = payload.kinds[i];
    if (kind === NodeKind.Tag && !f.showTags) continue;
    if (kind === NodeKind.Attachment && !f.showAttachments) continue;
    if (kind === NodeKind.Placeholder && f.existingOnly) continue;

    if (hasQuery || groupPredicates.length > 0) {
      target.path = payload.paths[i] ?? payload.ids[i];
      target.name = payload.labels[i];
      target.tags = tagsOf(payload, i);
    }
    if (hasQuery && !predicate(target)) continue;

    nodeVisible[i] = 1;
    for (let g = 0; g < groupPredicates.length; g++) {
      if (groupPredicates[g](target)) group[i] = g; // last matching rule wins
    }
  }

  if (mode === "local") {
    // Nodes that passed the kind and search gates, before the neighbourhood narrows the view.
    const gated = nodeVisible.slice();
    applyNeighbourhood(nodeVisible, adjacency, seedIndex, f.depth, n);
    if (f.showOrphans) {
      // "Orphans" means unlinked notes, which by definition are in nobody's neighbourhood. Add them
      // back so the local graph can still show everything in the vault that has no links at all.
      for (let i = 0; i < n; i++) {
        if (gated[i] && adjacency.offsets[i] === adjacency.offsets[i + 1]) nodeVisible[i] = 1;
      }
    }
  }

  markEdges(payload, nodeVisible, edgeVisible);

  if (!f.showOrphans) {
    const degree = new Uint32Array(n);
    for (let e = 0; e < m; e++) {
      if (!edgeVisible[e]) continue;
      degree[payload.edgeSrc[e]]++;
      degree[payload.edgeDst[e]]++;
    }
    for (let i = 0; i < n; i++) {
      if (nodeVisible[i] && degree[i] === 0 && i !== seedIndex) nodeVisible[i] = 0;
    }
    markEdges(payload, nodeVisible, edgeVisible);
  }

  let count = 0;
  for (let i = 0; i < n; i++) count += nodeVisible[i];

  let capped = false;
  if (count > maxNodes) {
    capped = true;
    const candidates: number[] = [];
    for (let i = 0; i < n; i++) if (nodeVisible[i]) candidates.push(i);
    candidates.sort(
      (a, b) =>
        payload.inDeg[b] + payload.outDeg[b] - (payload.inDeg[a] + payload.outDeg[a]) || a - b,
    );
    for (let k = maxNodes; k < candidates.length; k++) nodeVisible[candidates[k]] = 0;
    if (seedIndex !== undefined) nodeVisible[seedIndex] = 1;
    count = maxNodes;
    markEdges(payload, nodeVisible, edgeVisible);
  }

  const visibleNodes = new Uint32Array(count);
  let at = 0;
  for (let i = 0; i < n; i++) if (nodeVisible[i]) visibleNodes[at++] = i;

  let edgeCount = 0;
  for (let e = 0; e < m; e++) edgeCount += edgeVisible[e];
  const visibleEdges = new Uint32Array(edgeCount);
  at = 0;
  for (let e = 0; e < m; e++) if (edgeVisible[e]) visibleEdges[at++] = e;

  return { nodeVisible, edgeVisible, visibleNodes, visibleEdges, group, capped };
}

function markEdges(payload: GraphPayload, nodeVisible: Uint8Array, edgeVisible: Uint8Array): void {
  for (let e = 0; e < payload.m; e++) {
    edgeVisible[e] =
      nodeVisible[payload.edgeSrc[e]] === 1 && nodeVisible[payload.edgeDst[e]] === 1 ? 1 : 0;
  }
}

/** Keep only nodes within `depth` undirected hops of the seed. */
function applyNeighbourhood(
  nodeVisible: Uint8Array,
  adjacency: Adjacency,
  seedIndex: number | undefined,
  depth: number,
  n: number,
): void {
  if (seedIndex === undefined) {
    nodeVisible.fill(0);
    return;
  }
  const reach = new Uint8Array(n);
  let frontier = [seedIndex];
  reach[seedIndex] = 1;

  for (let level = 0; level < depth && frontier.length > 0; level++) {
    const next: number[] = [];
    for (const node of frontier) {
      const from = adjacency.offsets[node];
      const to = adjacency.offsets[node + 1];
      for (let k = from; k < to; k++) {
        const neighbour = adjacency.neighbours[k];
        if (reach[neighbour]) continue;
        reach[neighbour] = 1;
        next.push(neighbour);
      }
    }
    frontier = next;
  }

  for (let i = 0; i < n; i++) if (!reach[i]) nodeVisible[i] = 0;
  nodeVisible[seedIndex] = 1;
}

export function tagsOf(payload: GraphPayload, index: number): string[] {
  const from = payload.tagOffsets[index];
  const to = payload.tagOffsets[index + 1];
  if (from === to) return [];
  const out = new Array<string>(to - from);
  for (let k = from; k < to; k++) out[k - from] = payload.tagNames[payload.tagData[k]];
  return out;
}
