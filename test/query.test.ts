import assert from "node:assert/strict";
import { test } from "node:test";
import { compileQuery } from "../src/shared/query.ts";

const note = (path: string, tags: string[] = []) => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, ""),
  tags,
});

test("empty query matches everything", () => {
  assert.equal(compileQuery("   ")(note("a.md")), true);
});

test("bare term matches name, path or tag", () => {
  const p = compileQuery("alpha");
  assert.equal(p(note("notes/Alpha.md")), true);
  assert.equal(p(note("alpha/x.md")), true);
  assert.equal(p(note("x.md", ["alpha"])), true);
  assert.equal(p(note("x.md")), false);
});

test("field scopes", () => {
  assert.equal(compileQuery("path:notes/")(note("notes/A.md")), true);
  assert.equal(compileQuery("path:notes/")(note("other/A.md")), false);
  assert.equal(compileQuery("file:readme")(note("docs/README.md")), true);
  assert.equal(compileQuery("file:docs")(note("docs/README.md")), false);
});

test("tag matching is prefix aware and accepts a leading hash", () => {
  assert.equal(compileQuery("tag:work")(note("a.md", ["work/urgent"])), true);
  assert.equal(compileQuery("tag:#work")(note("a.md", ["work"])), true);
  assert.equal(compileQuery("tag:home")(note("a.md", ["work"])), false);
});

test("implicit AND, negation and OR", () => {
  assert.equal(compileQuery("alpha beta")(note("alpha/beta.md")), true);
  assert.equal(compileQuery("alpha beta")(note("alpha/gamma.md")), false);
  assert.equal(compileQuery("alpha -draft")(note("alpha/draft.md")), false);
  assert.equal(compileQuery("alpha OR beta")(note("beta.md")), true);
  assert.equal(compileQuery("alpha OR beta")(note("gamma.md")), false);
});

test("quoted phrases keep spaces", () => {
  const p = compileQuery('"my note"');
  assert.equal(p(note("dir/my note.md")), true);
  assert.equal(p(note("dir/mynote.md")), false);
});
