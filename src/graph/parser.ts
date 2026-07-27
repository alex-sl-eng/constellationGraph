import type { ParsedFile, RawRef } from "./types.ts";

export interface ParseInput {
  /** Vault-relative POSIX path. */
  path: string;
  text: string;
  mtime: number;
  ctime: number;
  size: number;
}

const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const TAG_CHAR = /[\p{L}\p{N}_\-/]/u;
const WORD_CHAR = /[\p{L}\p{N}_/]/u;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,6}#{1,6}(\s|$)/;

export function basenameNoExt(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * Parse one Markdown file into unresolved references, tags and aliases.
 *
 * Pure and allocation-light: a single line-oriented scan that tracks fenced code, inline code,
 * `%%comments%%` and HTML comments so that link-like text inside them is not treated as a link.
 * Resolution of references to actual files happens later, in the resolver.
 */
export function parseMarkdown(input: ParseInput): ParsedFile {
  const refs: RawRef[] = [];
  const tags = new Set<string>();
  const aliases: string[] = [];

  const lines = input.text.split("\n");
  let start = 0;

  if (lines.length > 1 && lines[0].trimEnd() === "---") {
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
      const t = lines[i].trimEnd();
      if (t === "---" || t === "...") {
        end = i;
        break;
      }
    }
    if (end > 0) {
      readFrontmatter(lines.slice(1, end), tags, aliases);
      start = end + 1;
    }
  }

  let fence: string | null = null;

  for (let li = start; li < lines.length; li++) {
    const line = lines[li];

    if (fence !== null) {
      const t = line.trimStart();
      if (t.startsWith(fence)) fence = null;
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      fence = open[1];
      continue;
    }
    if (line.length === 0) continue;

    scanLine(line, refs, tags);
  }

  return {
    path: input.path,
    title: basenameNoExt(input.path),
    refs,
    tags: [...tags],
    aliases,
    mtime: input.mtime,
    ctime: input.ctime,
    size: input.size,
  };
}

function scanLine(line: string, refs: RawRef[], tags: Set<string>): void {
  const isHeading = HEADING.test(line);
  let j = 0;
  const len = line.length;

  while (j < len) {
    const c = line[j];

    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") {
      let k = j;
      while (k < len && line[k] === "`") k++;
      const marker = line.slice(j, k);
      const end = line.indexOf(marker, k);
      j = end === -1 ? k : end + marker.length;
      continue;
    }
    if (c === "%" && line[j + 1] === "%") {
      const end = line.indexOf("%%", j + 2);
      j = end === -1 ? len : end + 2;
      continue;
    }
    if (c === "<" && line.startsWith("<!--", j)) {
      const end = line.indexOf("-->", j + 4);
      j = end === -1 ? len : end + 3;
      continue;
    }
    if (c === "!" && line.startsWith("![[", j)) {
      j = readWikilink(line, j + 3, true, refs);
      continue;
    }
    if (c === "[" && line[j + 1] === "[") {
      j = readWikilink(line, j + 2, false, refs);
      continue;
    }
    if (c === "!" && line[j + 1] === "[") {
      j = readMarkdownLink(line, j + 1, true, refs, tags);
      continue;
    }
    if (c === "[") {
      j = readMarkdownLink(line, j, false, refs, tags);
      continue;
    }
    if (c === "#" && !(isHeading && line.slice(0, j).trim() === "")) {
      j = readTag(line, j, tags);
      continue;
    }
    j++;
  }
}

function readWikilink(line: string, from: number, embed: boolean, refs: RawRef[]): number {
  const end = line.indexOf("]]", from);
  if (end === -1) return from;
  const body = line.slice(from, end);
  const target = normaliseTarget(body.split("|", 1)[0]);
  if (target) refs.push({ target, embed });
  return end + 2;
}

function readMarkdownLink(
  line: string,
  from: number,
  embed: boolean,
  refs: RawRef[],
  tags: Set<string>,
): number {
  // from points at '['
  let depth = 0;
  let i = from;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) break;
    }
  }
  if (i >= line.length || line[i + 1] !== "(") return from + 1;

  let j = i + 2;
  let paren = 1;
  let dest = "";
  for (; j < line.length; j++) {
    const ch = line[j];
    if (ch === "\\") {
      dest += line[j + 1] ?? "";
      j++;
      continue;
    }
    if (ch === "(") paren++;
    else if (ch === ")") {
      paren--;
      if (paren === 0) break;
    }
    dest += ch;
  }
  if (paren !== 0) return from + 1;

  dest = dest.trim();
  if (dest.startsWith("<")) {
    const close = dest.indexOf(">");
    dest = close === -1 ? dest.slice(1) : dest.slice(1, close);
  } else {
    const space = dest.search(/\s/);
    if (space !== -1) dest = dest.slice(0, space);
  }

  const decoded = decodeTarget(dest);
  const external = EXTERNAL_SCHEME.test(decoded) || decoded.startsWith("//");
  const target = normaliseTarget(decoded);

  // Link text can itself contain links or embeds: `[![img](a.png)](Target.md)`.
  const label = line.slice(from + 1, i);
  if (label.includes("[")) scanLine(label, refs, tags);

  if (target && !external) refs.push({ target, embed });
  return j + 1;
}

function readTag(line: string, at: number, tags: Set<string>): number {
  const prev = at > 0 ? line[at - 1] : "";
  if (prev && (WORD_CHAR.test(prev) || prev === "#")) return at + 1;

  let k = at + 1;
  while (k < line.length && TAG_CHAR.test(line[k])) k++;
  const tag = line.slice(at + 1, k).replace(/\/+$/, "");
  if (!tag || !/[^\d/]/.test(tag)) return at + 1;
  tags.add(tag);
  return k;
}

function normaliseTarget(raw: string): string {
  let t = raw.replace(/\\/g, "/").trim();
  const hash = t.indexOf("#");
  if (hash !== -1) t = t.slice(0, hash);
  t = t.trim();
  while (t.startsWith("./")) t = t.slice(2);
  while (t.startsWith("/")) t = t.slice(1);
  return t;
}

function decodeTarget(dest: string): string {
  if (!dest.includes("%")) return dest;
  try {
    return decodeURIComponent(dest);
  } catch {
    return dest;
  }
}

function readFrontmatter(lines: string[], tags: Set<string>, aliases: string[]): void {
  let listKey: "tags" | "aliases" | null = null;

  for (const line of lines) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const value = stripQuotes(item[1]);
      if (value) {
        if (listKey === "tags") tags.add(value.replace(/^#/, ""));
        else aliases.push(value);
      }
      continue;
    }

    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const rest = kv[2].trim();
    const isTags = key === "tags" || key === "tag";
    const isAliases = key === "aliases" || key === "alias";
    if (!isTags && !isAliases) {
      listKey = null;
      continue;
    }
    if (rest === "" || rest === "[]") {
      listKey = isTags ? "tags" : "aliases";
      continue;
    }
    listKey = null;
    const inner = rest.startsWith("[") ? rest.replace(/^\[|\]$/g, "") : rest;
    for (const part of inner.split(",")) {
      const value = stripQuotes(part.trim());
      if (!value) continue;
      if (isTags) tags.add(value.replace(/^#/, ""));
      else aliases.push(value);
    }
  }
}

function stripQuotes(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).trim();
  }
  return v;
}
