import { basenameNoExt } from "./parser.ts";
import {
  EdgeKind,
  MARKDOWN_EXTENSIONS,
  NodeKind,
  type GraphEdge,
  type GraphModel,
  type GraphNode,
  type ParsedFile,
} from "./types.ts";

/** Vault-relative path lookups used to resolve link targets. */
class PathIndex {
  private readonly exact = new Map<string, string>();
  private readonly noExt = new Map<string, string>();
  private readonly byBase = new Map<string, string>();

  constructor(paths: Iterable<string>) {
    for (const p of paths) {
      const lower = p.toLowerCase();
      this.exact.set(lower, p);
      keepShortest(this.noExt, stripExtension(lower), p);
      keepShortest(this.byBase, basenameNoExt(lower), p);
    }
  }

  /** Obsidian precedence: exact path, then extension-less path, then unique-ish basename. */
  lookup(target: string, fromDir: string): string | undefined {
    const candidates = [target];
    if (fromDir) candidates.push(joinPath(fromDir, target));

    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      const hit = this.exact.get(lower) ?? this.noExt.get(stripExtension(lower));
      if (hit) return hit;
    }
    if (!target.includes("/")) {
      return this.byBase.get(stripExtension(target.toLowerCase()));
    }
    return undefined;
  }
}

function keepShortest(map: Map<string, string>, key: string, value: string): void {
  const existing = map.get(key);
  if (existing === undefined || value.length < existing.length) map.set(key, value);
}

export function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function stripExtension(path: string): string {
  const ext = extensionOf(path);
  return ext && MARKDOWN_EXTENSIONS.has(ext) ? path.slice(0, -(ext.length + 1)) : path;
}

export function joinPath(dir: string, rel: string): string {
  const parts = dir ? dir.split("/") : [];
  for (const segment of rel.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/**
 * Turn parsed files into the graph model: note nodes for real files, placeholder nodes for
 * unresolved links, attachment nodes for non-Markdown targets, and tag nodes for tags.
 */
export function buildGraph(files: readonly ParsedFile[]): GraphModel {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const index = new Map<string, number>();

  const addNode = (node: GraphNode): number => {
    const existing = index.get(node.id);
    if (existing !== undefined) return existing;
    const i = nodes.length;
    nodes.push(node);
    index.set(node.id, i);
    return i;
  };

  for (const file of files) {
    addNode({
      id: file.path,
      label: file.title,
      kind: NodeKind.Note,
      path: file.path,
      ctime: file.ctime,
      tags: file.tags,
      inDeg: 0,
      outDeg: 0,
    });
  }

  const paths = new PathIndex(files.map((f) => f.path));
  const seen = new Map<number, number>(); // src*STRIDE+dst -> edge index
  const STRIDE = 1 << 22;

  const addEdge = (src: number, dst: number, kind: number): void => {
    if (src === dst) return;
    const key = src * STRIDE + dst;
    const existing = seen.get(key);
    if (existing !== undefined) {
      edges[existing].weight++;
      return;
    }
    seen.set(key, edges.length);
    edges.push({ src, dst, kind: kind as GraphEdge["kind"], weight: 1 });
  };

  for (const file of files) {
    const src = index.get(file.path)!;
    const fromDir = dirOf(file.path);

    for (const ref of file.refs) {
      const resolved = paths.lookup(ref.target, fromDir);
      let dst: number;

      if (resolved !== undefined) {
        dst = index.get(resolved)!;
      } else {
        const ext = extensionOf(ref.target);
        const isMarkdownish = ext === "" || MARKDOWN_EXTENSIONS.has(ext);
        const normalised = ref.target.includes("/") ? joinPath(fromDir, ref.target) : ref.target;
        dst = isMarkdownish
          ? addNode({
              id: `unresolved:${normalised.toLowerCase()}`,
              label: basenameNoExt(normalised),
              kind: NodeKind.Placeholder,
              ctime: file.ctime,
              tags: [],
              inDeg: 0,
              outDeg: 0,
            })
          : addNode({
              id: `attachment:${normalised.toLowerCase()}`,
              label: normalised.slice(normalised.lastIndexOf("/") + 1),
              kind: NodeKind.Attachment,
              path: normalised,
              ctime: file.ctime,
              tags: [],
              inDeg: 0,
              outDeg: 0,
            });
      }
      addEdge(src, dst, ref.embed ? EdgeKind.Embed : EdgeKind.Link);
    }

    for (const tag of file.tags) {
      const dst = addNode({
        id: `tag:${tag.toLowerCase()}`,
        label: `#${tag}`,
        kind: NodeKind.Tag,
        ctime: file.ctime,
        tags: [tag],
        inDeg: 0,
        outDeg: 0,
      });
      addEdge(src, dst, EdgeKind.Tag);
    }
  }

  for (const edge of edges) {
    nodes[edge.src].outDeg++;
    nodes[edge.dst].inDeg++;
  }

  return { nodes, edges, index };
}
