/** Shared graph model types. Kept dependency-free so workers and the webview can import them. */

export const NodeKind = {
  Note: 0,
  Placeholder: 1,
  Attachment: 2,
  Tag: 3,
} as const;
export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind];

export const EdgeKind = {
  Link: 0,
  Embed: 1,
  Tag: 2,
} as const;
export type EdgeKind = (typeof EdgeKind)[keyof typeof EdgeKind];

/** A reference to another file as literally written in a note. */
export interface RawRef {
  /** Target text with alias and anchor stripped, slashes normalised. */
  target: string;
  embed: boolean;
}

/** Result of parsing one file. Pure data: cacheable and structured-clone friendly. */
export interface ParsedFile {
  /** Vault-relative POSIX path. */
  path: string;
  /** Basename without extension. */
  title: string;
  refs: RawRef[];
  tags: string[];
  aliases: string[];
  mtime: number;
  ctime: number;
  size: number;
}

export interface GraphNode {
  id: string;
  label: string;
  kind: NodeKind;
  /** Vault-relative path for notes and attachments; undefined for tags/placeholders. */
  path?: string;
  ctime: number;
  tags: string[];
  inDeg: number;
  outDeg: number;
}

export interface GraphEdge {
  src: number;
  dst: number;
  kind: EdgeKind;
  weight: number;
}

export interface GraphModel {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** node id -> index */
  index: Map<string, number>;
}

/**
 * Wire format between extension host and webview. Dense typed arrays so that every hot path
 * (filter, layout, render, hit-test) is an array scan with no per-node allocation.
 */
export interface GraphPayload {
  version: number;
  n: number;
  m: number;
  ids: string[];
  labels: string[];
  paths: (string | undefined)[];
  kinds: Uint8Array;
  inDeg: Uint32Array;
  outDeg: Uint32Array;
  ctime: Float64Array;
  tagNames: string[];
  tagOffsets: Uint32Array;
  tagData: Uint32Array;
  edgeSrc: Uint32Array;
  edgeDst: Uint32Array;
  edgeKind: Uint8Array;
  edgeWeight: Uint16Array;
}

/** Undirected compressed-sparse-row adjacency, built once per payload. */
export interface Adjacency {
  offsets: Uint32Array;
  neighbours: Uint32Array;
}

export const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdx"]);

export const ATTACHMENT_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "svg",
  "webp",
  "avif",
  "ico",
  "pdf",
  "canvas",
  "csv",
  "json",
  "yaml",
  "yml",
  "txt",
  "rtf",
  "mp3",
  "wav",
  "ogg",
  "m4a",
  "flac",
  "3gp",
  "mp4",
  "webm",
  "mov",
  "mkv",
  "ogv",
  "zip",
  "gz",
  "tar",
  "7z",
  "xlsx",
  "docx",
  "pptx",
  "epub",
]);
