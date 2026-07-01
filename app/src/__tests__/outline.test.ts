// @vitest-environment jsdom
//
// extractOutline is pure, but building a doc in the real editor schema needs
// an Editor instance (hence jsdom).
import { describe, it, expect } from "vitest";
import { Editor } from "@tiptap/react";
import { editorExtensions } from "../components/EditorPane";
import { extractOutline } from "../outline";

function makeEditor() {
  return new Editor({
    element: document.createElement("div"),
    extensions: editorExtensions,
  });
}

const heading = (level: number, text: string) => ({
  type: "heading",
  attrs: { level },
  content: text ? [{ type: "text", text }] : [],
});
const para = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

describe("extractOutline", () => {
  it("returns [] for an empty doc", () => {
    const editor = makeEditor();
    expect(extractOutline(editor.state.doc)).toEqual([]);
    editor.destroy();
  });

  it("collects H1/H2 entries with titles, levels, and selection-ready positions", () => {
    const editor = makeEditor();
    editor.commands.setContent({
      type: "doc",
      content: [
        heading(1, "Chapter One"),
        para("Intro text."),
        heading(2, "Section A"),
        para("Section body."),
        heading(3, "Deep heading is excluded"),
        heading(1, "Chapter Two"),
        para("More prose."),
      ],
    });

    const entries = extractOutline(editor.state.doc);
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.title)).toEqual([
      "Chapter One",
      "Section A",
      "Chapter Two",
    ]);
    expect(entries.map((e) => e.level)).toEqual([1, 2, 1]);
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i].pos).toBeGreaterThan(entries[i - 1].pos);
    }

    // pos must land INSIDE the heading so the sidebar's click handler puts
    // the caret in the heading itself.
    editor.commands.setTextSelection(entries[1].pos);
    expect(editor.state.selection.$from.parent.type.name).toBe("heading");
    expect(editor.state.selection.$from.parent.attrs.level).toBe(2);
    editor.destroy();
  });

  it('falls back to "(untitled)" for an empty heading', () => {
    const editor = makeEditor();
    editor.commands.setContent({
      type: "doc",
      content: [heading(1, ""), para("Body.")],
    });
    const entries = extractOutline(editor.state.doc);
    expect(entries).toHaveLength(1);
    expect(entries[0].title).toBe("(untitled)");
    expect(entries[0].level).toBe(1);
    editor.destroy();
  });
});
