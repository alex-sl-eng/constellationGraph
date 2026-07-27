import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown } from "../src/graph/parser.ts";

function parse(text: string, path = "notes/Source.md") {
  return parseMarkdown({ path, text, mtime: 1, ctime: 1, size: text.length });
}

test("extracts wikilinks with aliases and anchors", () => {
  const r = parse("See [[Target]], [[Other|an alias]], [[Deep/Note#Heading]], [[B#^block]].");
  assert.deepEqual(
    r.refs.map((x) => x.target),
    ["Target", "Other", "Deep/Note", "B"],
  );
  assert.equal(
    r.refs.every((x) => !x.embed),
    true,
  );
});

test("extracts embeds", () => {
  const r = parse("![[Picture.png]] and ![alt](assets/x%20y.png) and [txt](Other.md)");
  assert.deepEqual(r.refs, [
    { target: "Picture.png", embed: true },
    { target: "assets/x y.png", embed: true },
    { target: "Other.md", embed: false },
  ]);
});

test("ignores same-file anchors, external links and mailto", () => {
  const r = parse("[[#Heading]] [x](https://example.com) [y](mailto:a@b.c) [z](//cdn/x.md)");
  assert.deepEqual(r.refs, []);
});

test("ignores links in fenced code, inline code and comments", () => {
  const r = parse(
    [
      "```md",
      "[[NotALink]]",
      "```",
      "`[[AlsoNot]]`",
      "%%[[Commented]]%%",
      "<!-- [[Html]] -->",
      "[[Real]]",
    ].join("\n"),
  );
  assert.deepEqual(
    r.refs.map((x) => x.target),
    ["Real"],
  );
});

test("respects escapes", () => {
  const r = parse("\\[[Escaped]] [[Kept]]");
  assert.deepEqual(
    r.refs.map((x) => x.target),
    ["Kept"],
  );
});

test("extracts inline tags but not headings or numbers", () => {
  const r = parse("# Heading\n#project/alpha and #done, not #123 nor a#b\n");
  assert.deepEqual(r.tags.sort(), ["done", "project/alpha"]);
});

test("reads frontmatter tags and aliases in both YAML shapes", () => {
  const r = parse(
    ["---", "tags: [alpha, '#beta']", "aliases:", "  - First", '  - "Second"', "---", "body"].join(
      "\n",
    ),
  );
  assert.deepEqual(r.tags.sort(), ["alpha", "beta"]);
  assert.deepEqual(r.aliases, ["First", "Second"]);
});

test("derives title from path", () => {
  assert.equal(parse("x", "a/b/My Note.md").title, "My Note");
});

test("handles nested brackets in markdown links", () => {
  const r = parse("[![img](a.png)](Target.md)");
  assert.deepEqual(
    r.refs.map((x) => x.target),
    ["a.png", "Target.md"],
  );
});
