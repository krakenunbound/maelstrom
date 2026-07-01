// @vitest-environment jsdom
//
// Export serializers. toMarkdown is a pure recursive walker over TipTap doc
// JSON; toHtml wraps TipTap's generateHTML in a standalone page (needs jsdom
// because ProseMirror's DOMSerializer renders through document).
import { describe, it, expect } from "vitest";
import { toMarkdown } from "../markdown";
import { toHtml } from "../html";

const doc = { type: "doc", content: [
  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Rage" }] },
  { type: "paragraph", content: [
    { type: "text", text: "Benefit:", marks: [{ type: "bold" }] },
    { type: "text", text: " +4 Strength." }] },
  { type: "bulletList", content: [
    { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Fast movement" }] }] }] },
  { type: "table", content: [
    { type: "tableRow", content: [
      { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Level" }] }] },
      { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "BAB" }] }] }] },
    { type: "tableRow", content: [
      { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "1st" }] }] },
      { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "+1" }] }] }] }] },
] };

describe("toMarkdown", () => {
  it("serializes headings, marks, lists, pipe tables", () => {
    expect(toMarkdown(doc)).toBe(
`## Rage

**Benefit:** +4 Strength.

- Fast movement

| Level | BAB |
| --- | --- |
| 1st | +1 |
`);
  });

  it("numbers ordered lists and indents nested lists past the parent marker", () => {
    const d = { type: "doc", content: [
      { type: "orderedList", content: [
        { type: "listItem", content: [
          { type: "paragraph", content: [{ type: "text", text: "First" }] }] },
        { type: "listItem", content: [
          { type: "paragraph", content: [{ type: "text", text: "Second" }] },
          { type: "bulletList", content: [
            { type: "listItem", content: [
              { type: "paragraph", content: [{ type: "text", text: "Nested" }] }] }] }] },
      ] },
    ] };
    expect(toMarkdown(d)).toBe(
`1. First
2. Second
   - Nested
`);
  });

  it("escapes pipe characters inside table cells", () => {
    const d = { type: "doc", content: [
      { type: "table", content: [
        { type: "tableRow", content: [
          { type: "tableCell", content: [
            { type: "paragraph", content: [{ type: "text", text: "a | b" }] }] }] }] },
    ] };
    expect(toMarkdown(d)).toContain("| a \\| b |");
  });

  it("renders superscript/subscript marks as HTML tags", () => {
    const d = { type: "doc", content: [
      { type: "paragraph", content: [
        { type: "text", text: "x" },
        { type: "text", text: "2", marks: [{ type: "superscript" }] },
        { type: "text", text: " and H" },
        { type: "text", text: "2", marks: [{ type: "subscript" }] },
        { type: "text", text: "O" }] },
    ] };
    expect(toMarkdown(d)).toBe("x<sup>2</sup> and H<sub>2</sub>O\n");
  });

  it("renders read-aloud blocks as blockquotes", () => {
    const d = { type: "doc", content: [
      { type: "readAloud", content: [
        { type: "paragraph", content: [{ type: "text", text: "The chamber smells of salt and smoke." }] },
      ] },
    ] };
    expect(toMarkdown(d)).toBe("> The chamber smells of salt and smoke.\n");
  });

  it("keeps mark boundary whitespace outside the delimiters", () => {
    const d = { type: "doc", content: [
      { type: "paragraph", content: [
        { type: "text", text: " padded ", marks: [{ type: "italic" }] },
        { type: "text", text: "after" }] },
    ] };
    expect(toMarkdown(d)).toBe(" *padded* after\n");
  });

  it("serializes an empty doc to the empty string", () => {
    expect(toMarkdown({ type: "doc" })).toBe("");
    expect(toMarkdown({ type: "doc", content: [] })).toBe("");
  });

  it("renders empty padded table cells as empty cells", () => {
    const d = { type: "doc", content: [
      { type: "table", content: [
        { type: "tableRow", content: [
          { type: "tableCell", content: [{ type: "paragraph", content: [] }] },
          { type: "tableCell", content: [
            { type: "paragraph", content: [{ type: "text", text: "x" }] }] }] }] },
    ] };
    expect(toMarkdown(d)).toBe("|  | x |\n");
  });

  it("renders sidebar blocks with horizontal rules above and below", () => {
    const d = { type: "doc", content: [
      { type: "sidebar", content: [
        { type: "paragraph", content: [{ type: "text", text: "Why a Revision?" }] },
      ] },
    ] };
    expect(toMarkdown(d)).toBe("---\n\nWhy a Revision?\n\n---\n");
  });

  it("preserves indented label paragraphs in markdown", () => {
    const d = { type: "doc", content: [
      {
        type: "paragraph",
        attrs: { paragraphStyle: "indented-label" },
        content: [{ type: "text", text: "Alignment: Any nonlawful." }],
      },
    ] };
    expect(toMarkdown(d)).toBe("  Alignment: Any nonlawful.\n");
  });

  it("preserves resized images as markdown-compatible HTML", () => {
    const d = { type: "doc", content: [
      {
        type: "image",
        attrs: {
          src: "data:image/png;base64,abc",
          alt: "Map",
          imageWidth: 45,
        },
      },
    ] };
    expect(toMarkdown(d)).toBe(
      '<img src="data:image/png;base64,abc" alt="Map" style="width: 45%; height: auto;">\n',
    );
  });
});

describe("toHtml", () => {
  it("renders the doc via the editor schema inside a standalone page", () => {
    const html = toHtml(doc, "Barbarian");
    expect(html.toLowerCase()).toContain("<!doctype html>");
    expect(html).toContain("<h2>");
    expect(html).toContain("<table");
    expect(html).toContain("<strong>");
    expect(html).toContain("<style>");
    expect(html).toContain("<title>Barbarian</title>");
  });

  it("renders sidebar blocks with the export sidebar class", () => {
    const html = toHtml({ type: "doc", content: [
      { type: "sidebar", content: [
        { type: "paragraph", content: [{ type: "text", text: "Why a Revision?" }] },
      ] },
    ] }, "Sidebar");
    expect(html).toContain('data-type="sidebar"');
    expect(html).toContain('class="sidebar-block"');
  });

  it("renders read-aloud blocks with the export read-aloud class", () => {
    const html = toHtml({ type: "doc", content: [
      { type: "readAloud", content: [
        { type: "paragraph", content: [{ type: "text", text: "The chamber smells of salt and smoke." }] },
      ] },
    ] }, "Read Aloud");
    expect(html).toContain('data-type="read-aloud"');
    expect(html).toContain('class="read-aloud-block"');
    expect(html).toContain(".read-aloud-block");
  });

  it("renders indented label paragraphs with the editor/export class", () => {
    const html = toHtml({ type: "doc", content: [
      {
        type: "paragraph",
        attrs: { paragraphStyle: "indented-label" },
        content: [{ type: "text", text: "Hit Die: d12." }],
      },
    ] }, "Indented");
    expect(html).toContain('class="indented-label-paragraph"');
    expect(html).toContain(".indented-label-paragraph");
  });

  it("renders table fit and scale attributes with export styling", () => {
    const html = toHtml({ type: "doc", content: [
      { type: "table", attrs: { tableLayout: "fit", tableScale: "tiny" }, content: [
        { type: "tableRow", content: [
          { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Base" }] }] },
          { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Reduced" }] }] },
        ] },
      ] },
    ] }, "Table");
    expect(html).toContain('data-maelstrom-table-layout="fit"');
    expect(html).toContain('data-maelstrom-table-scale="tiny"');
    expect(html).toContain('table[data-maelstrom-table-scale="tiny"]');
    expect(html).toContain('table[data-maelstrom-table-layout="fit"]');
  });

  it("renders resized image attributes and export image styling", () => {
    const html = toHtml({ type: "doc", content: [
      {
        type: "image",
        attrs: { src: "data:image/png;base64,abc", alt: "Map", imageWidth: 45 },
      },
    ] }, "Image");
    expect(html).toContain('data-maelstrom-image-width="45"');
    expect(html).toContain('style="width: 45%; height: auto;"');
    expect(html).toContain("img {");
  });

  it("escapes the title", () => {
    const html = toHtml({ type: "doc", content: [] }, '<script>"&');
    expect(html).toContain("<title>&lt;script&gt;&quot;&amp;</title>");
    expect(html).not.toContain("<title><script>");
  });
});
