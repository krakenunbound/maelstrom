// @vitest-environment jsdom
//
// Schema contract tests: the editor built from EditorPane's extension set
// must accept everything src/pipeline/serialize.ts emits (Task 12), because
// Task 17 pipes that JSON straight into editor.commands.insertContent.
import { describe, it, expect } from "vitest";
// @tiptap/react re-exports all of @tiptap/core; import from the package this
// app actually declares so we don't lean on a phantom transitive dependency.
import { Editor } from "@tiptap/react";
import { editorExtensions } from "../EditorPane";

/** Loose JSON-node shape for structural assertions — v3's getJSON() returns
 * a NodeType/TextType union that doesn't allow uniform `.content` access. */
interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string }[];
  content?: JsonNode[];
}

function makeEditor(content?: Record<string, unknown>) {
  return new Editor({
    element: document.createElement("div"),
    extensions: editorExtensions,
    content,
  });
}

/** A doc in the exact shape the pipeline serializer produces. */
const serializerDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Skills" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Use " },
        { type: "text", text: "Balance", marks: [{ type: "bold" }] },
        { type: "text", text: " checks", marks: [{ type: "italic" }] },
        { type: "text", text: "1", marks: [{ type: "superscript" }] },
        { type: "text", text: "x", marks: [{ type: "subscript" }] },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: "First item" }] }],
        },
        {
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Second item" }] }],
        },
      ],
    },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Skill" }] }] },
            { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Ability" }] }] },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Balance" }] }] },
            { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Dex" }] }] },
          ],
        },
        {
          // The serializer pads short rows with EMPTY cells (paragraph with
          // no content) — the schema must accept them (serialize.ts).
          type: "tableRow",
          content: [
            { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Climb" }] }] },
            { type: "tableCell", content: [{ type: "paragraph", content: [] }] },
          ],
        },
      ],
    },
  ],
};

describe("EditorPane schema", () => {
  it("registers every node and mark the pipeline serializer emits", () => {
    const editor = makeEditor();
    const { nodes, marks } = editor.schema;
    for (const n of [
      "paragraph",
      "heading",
      "bulletList",
      "orderedList",
      "listItem",
      "table",
      "tableRow",
      "tableHeader",
      "tableCell",
      "sidebar",
      "image",
      "text",
    ]) {
      expect(nodes[n], `node ${n}`).toBeDefined();
    }
    for (const m of ["bold", "italic", "superscript", "subscript"]) {
      expect(marks[m], `mark ${m}`).toBeDefined();
    }
    editor.destroy();
  });

  it("round-trips a serializer-shaped doc through setContent/getJSON", () => {
    const editor = makeEditor();
    editor.commands.setContent(serializerDoc);
    const json = editor.getJSON() as JsonNode;

    expect(json.type).toBe("doc");
    const [heading, para, list, table] = json.content!;

    expect(heading.type).toBe("heading");
    expect(heading.attrs).toMatchObject({ level: 2 });
    expect(heading.content![0].text).toBe("Skills");

    expect(para.type).toBe("paragraph");
    expect(para.content!.map((t) => t.marks?.map((m) => m.type) ?? [])).toEqual([
      [],
      ["bold"],
      ["italic"],
      ["superscript"],
      ["subscript"],
    ]);
    expect(para.content!.map((t) => t.text)).toEqual(["Use ", "Balance", " checks", "1", "x"]);

    expect(list.type).toBe("bulletList");
    expect(list.content).toHaveLength(2);
    expect(list.content![0].type).toBe("listItem");
    expect(list.content![0].content![0].type).toBe("paragraph");
    expect(list.content![0].content![0].content![0].text).toBe("First item");

    expect(table.type).toBe("table");
    expect(table.content).toHaveLength(3);
    const [headerRow, bodyRow, paddedRow] = table.content!;
    expect(headerRow.type).toBe("tableRow");
    expect(headerRow.content!.map((c) => c.type)).toEqual(["tableHeader", "tableHeader"]);
    expect(bodyRow.content!.map((c) => c.type)).toEqual(["tableCell", "tableCell"]);
    expect(headerRow.content![0].content![0].content![0].text).toBe("Skill");
    expect(bodyRow.content![1].content![0].content![0].text).toBe("Dex");
    // empty padded cell survives: paragraph present, no text content
    const emptyCell = paddedRow.content![1];
    expect(emptyCell.type).toBe("tableCell");
    expect(emptyCell.content![0].type).toBe("paragraph");
    expect(emptyCell.content![0].content ?? []).toHaveLength(0);

    editor.destroy();
  });

  it("restricts headings to levels 1-4 and inserts content via insertContent", () => {
    const editor = makeEditor();
    // Task 17 uses insertContent with serializer output — make sure the
    // command path works, not just setContent.
    editor.commands.insertContent({
      type: "heading",
      attrs: { level: 4 },
      content: [{ type: "text", text: "Appendix" }],
    });
    const inserted = (editor.getJSON() as JsonNode).content!.find((n) => n.type === "heading");
    expect(inserted).toBeDefined();
    expect(inserted!.attrs).toMatchObject({ level: 4 });

    // Heading extension is configured with levels [1,2,3,4]; toggling an
    // unsupported level must be a no-op command.
    expect(editor.can().toggleHeading({ level: 5 as 1 })).toBe(false);
    editor.destroy();
  });

  it("wraps selected blocks in a sidebar node", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Why a Revision?" }] },
      ],
    });
    editor.commands.selectAll();
    expect(editor.commands.toggleWrap("sidebar")).toBe(true);
    const json = editor.getJSON() as JsonNode;
    expect(json.content![0].type).toBe("sidebar");
    expect(json.content![0].content![0].type).toBe("paragraph");
    editor.destroy();
  });

  it("wraps selected blocks in a read-aloud node", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "A cold wind blows through the room." }] },
      ],
    });
    editor.commands.selectAll();
    expect(editor.commands.toggleWrap("readAloud")).toBe(true);
    const json = editor.getJSON() as JsonNode;
    expect(json.content![0].type).toBe("readAloud");
    expect(json.content![0].content![0].type).toBe("paragraph");
    editor.destroy();
  });

  it("preserves indented label paragraph attributes", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { paragraphStyle: "indented-label" },
          content: [{ type: "text", text: "Alignment: Any nonlawful." }],
        },
      ],
    });
    const json = editor.getJSON() as JsonNode;
    expect(json.content![0].attrs).toMatchObject({ paragraphStyle: "indented-label" });
    editor.destroy();
  });

  it("pressing Enter at the end of an indented label paragraph exits to a normal paragraph", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { paragraphStyle: "indented-label" },
          content: [{ type: "text", text: "Hit Die: d12." }],
        },
      ],
    });
    editor.commands.focus("end");
    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    const json = editor.getJSON() as JsonNode;
    expect(json.content).toHaveLength(2);
    expect(json.content![0].attrs).toMatchObject({ paragraphStyle: "indented-label" });
    expect(json.content![1].type).toBe("paragraph");
    expect(json.content![1].attrs?.paragraphStyle ?? null).toBeNull();
    editor.destroy();
  });

  it("pressing Enter in an empty indented label paragraph clears the indent in place", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { paragraphStyle: "indented-label" },
        },
      ],
    });
    editor.commands.focus("end");
    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    const json = editor.getJSON() as JsonNode;
    expect(json.content).toHaveLength(1);
    expect(json.content![0].type).toBe("paragraph");
    expect(json.content![0].attrs?.paragraphStyle ?? null).toBeNull();
    editor.destroy();
  });

  it("preserves table fit and autoscaled tiny attributes", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        {
          type: "table",
          attrs: { tableLayout: "fit", tableScale: "tiny" },
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Base" }] }] },
                { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Reduced" }] }] },
              ],
            },
          ],
        },
      ],
    });
    const json = editor.getJSON() as JsonNode;
    expect(json.content![0].attrs).toMatchObject({
      tableLayout: "fit",
      tableScale: "tiny",
    });
    editor.destroy();
  });

  it("preserves resized image width attributes", () => {
    const editor = makeEditor({
      type: "doc",
      content: [
        {
          type: "image",
          attrs: {
            src: "data:image/png;base64,abc",
            alt: "Map",
            imageWidth: 45,
          },
        },
      ],
    });
    const json = editor.getJSON() as JsonNode;
    expect(json.content![0].type).toBe("image");
    expect(json.content![0].attrs).toMatchObject({
      src: "data:image/png;base64,abc",
      alt: "Map",
      imageWidth: 45,
    });
    editor.destroy();
  });
});
