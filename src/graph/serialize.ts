import type { Adjacency, GraphModel, GraphPayload } from "./types.ts";

export const PAYLOAD_VERSION = 1;

/** Flatten the graph model into typed arrays for transfer to the webview. */
export function serializeGraph(model: GraphModel): GraphPayload {
  const n = model.nodes.length;
  const m = model.edges.length;

  const ids = new Array<string>(n);
  const labels = new Array<string>(n);
  const paths = new Array<string | undefined>(n);
  const kinds = new Uint8Array(n);
  const inDeg = new Uint32Array(n);
  const outDeg = new Uint32Array(n);
  const ctime = new Float64Array(n);
  const tagOffsets = new Uint32Array(n + 1);

  const tagIds = new Map<string, number>();
  const tagNames: string[] = [];
  const tagData: number[] = [];

  for (let i = 0; i < n; i++) {
    const node = model.nodes[i];
    ids[i] = node.id;
    labels[i] = node.label;
    paths[i] = node.path;
    kinds[i] = node.kind;
    inDeg[i] = node.inDeg;
    outDeg[i] = node.outDeg;
    ctime[i] = node.ctime;
    tagOffsets[i] = tagData.length;
    for (const tag of node.tags) {
      const lower = tag.toLowerCase();
      let id = tagIds.get(lower);
      if (id === undefined) {
        id = tagNames.length;
        tagIds.set(lower, id);
        tagNames.push(lower);
      }
      tagData.push(id);
    }
  }
  tagOffsets[n] = tagData.length;

  const edgeSrc = new Uint32Array(m);
  const edgeDst = new Uint32Array(m);
  const edgeKind = new Uint8Array(m);
  const edgeWeight = new Uint16Array(m);
  for (let e = 0; e < m; e++) {
    const edge = model.edges[e];
    edgeSrc[e] = edge.src;
    edgeDst[e] = edge.dst;
    edgeKind[e] = edge.kind;
    edgeWeight[e] = Math.min(edge.weight, 0xffff);
  }

  return {
    version: PAYLOAD_VERSION,
    n,
    m,
    ids,
    labels,
    paths,
    kinds,
    inDeg,
    outDeg,
    ctime,
    tagNames,
    tagOffsets,
    tagData: new Uint32Array(tagData),
    edgeSrc,
    edgeDst,
    edgeKind,
    edgeWeight,
  };
}

/** Build undirected CSR adjacency in two counting passes; no intermediate arrays per node. */
export function buildAdjacency(n: number, src: Uint32Array, dst: Uint32Array): Adjacency {
  const offsets = new Uint32Array(n + 1);
  const m = src.length;

  for (let e = 0; e < m; e++) {
    offsets[src[e] + 1]++;
    offsets[dst[e] + 1]++;
  }
  for (let i = 0; i < n; i++) offsets[i + 1] += offsets[i];

  const neighbours = new Uint32Array(m * 2);
  const cursor = offsets.slice(0, n);
  for (let e = 0; e < m; e++) {
    const a = src[e];
    const b = dst[e];
    neighbours[cursor[a]++] = b;
    neighbours[cursor[b]++] = a;
  }
  return { offsets, neighbours };
}
