import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown } from "../src/graph/parser.ts";
import { buildGraph, joinPath } from "../src/graph/resolver.ts";
import { buildAdjacency, serializeGraph } from "../src/graph/serialize.ts";
import { NodeKind } from "../src/graph/types.ts";

function file(path: string, text: string) {
  return parseMarkdown({ path, text, mtime: 1, ctime: 1, size: text.length });
}

test("joinPath normalises . and ..", () => {
  assert.equal(joinPath("a/b", "../c/d.md"), "a/c/d.md");
  assert.equal(joinPath("a/b", "./e.md"), "a/b/e.md");
  assert.equal(joinPath("", "x.md"), "x.md");
});

test("resolves by basename, by path and relative to the source file", () => {
  const model = buildGraph([
    file("a/One.md", "[[Two]] [[b/Three]] [[../a/One2.md]]"),
    file("b/Two.md", ""),
    file("b/Three.md", ""),
    file("a/One2.md", ""),
  ]);
  const at = (id: string) => model.index.get(id)!;
  const targets = model.edges
    .filter((e) => e.src === at("a/One.md"))
    .map((e) => model.nodes[e.dst].id)
    .sort();
  assert.deepEqual(targets, ["a/One2.md", "b/Three.md", "b/Two.md"]);
});

test("prefers the shortest path for ambiguous basenames", () => {
  const model = buildGraph([
    file("Source.md", "[[Dup]]"),
    file("deep/folder/Dup.md", ""),
    file("Dup.md", ""),
  ]);
  const edge = model.edges[0];
  assert.equal(model.nodes[edge.dst].id, "Dup.md");
});

test("creates placeholder and attachment nodes", () => {
  const model = buildGraph([file("A.md", "[[Ghost]] ![[img/pic.png]]")]);
  const kinds = new Map(model.nodes.map((n) => [n.id, n.kind]));
  assert.equal(kinds.get("unresolved:ghost"), NodeKind.Placeholder);
  assert.equal(kinds.get("attachment:img/pic.png"), NodeKind.Attachment);
});

test("creates tag nodes and counts degrees", () => {
  const model = buildGraph([file("A.md", "#shared [[B]]"), file("B.md", "#shared")]);
  const tag = model.nodes[model.index.get("tag:shared")!];
  assert.equal(tag.kind, NodeKind.Tag);
  assert.equal(tag.inDeg, 2);
  assert.equal(model.nodes[model.index.get("B.md")!].inDeg, 1);
});

test("collapses duplicate links into one weighted edge and drops self links", () => {
  const model = buildGraph([file("A.md", "[[B]] [[B]] [[B]] [[A]]"), file("B.md", "")]);
  assert.equal(model.edges.length, 1);
  assert.equal(model.edges[0].weight, 3);
});

test("serialisation round-trips node data and tags", () => {
  const model = buildGraph([file("A.md", "#x #y [[B]]"), file("B.md", "")]);
  const p = serializeGraph(model);
  assert.equal(p.n, model.nodes.length);
  assert.equal(p.m, model.edges.length);
  const a = model.index.get("A.md")!;
  const tags = Array.from(
    p.tagData.slice(p.tagOffsets[a], p.tagOffsets[a + 1]),
    (t) => p.tagNames[t],
  );
  assert.deepEqual(tags.sort(), ["x", "y"]);
});

test("adjacency is undirected and complete", () => {
  const model = buildGraph([file("A.md", "[[B]] [[C]]"), file("B.md", "[[C]]"), file("C.md", "")]);
  const p = serializeGraph(model);
  const adj = buildAdjacency(p.n, p.edgeSrc, p.edgeDst);
  const neighboursOf = (i: number) =>
    Array.from(adj.neighbours.slice(adj.offsets[i], adj.offsets[i + 1]))
      .map((j) => p.ids[j])
      .sort();
  assert.deepEqual(neighboursOf(model.index.get("C.md")!), ["A.md", "B.md"]);
  assert.equal(adj.neighbours.length, p.m * 2);
});
