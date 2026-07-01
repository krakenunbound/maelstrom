// Pure outline extraction for the chapter sidebar (Task 18).
//
// Walks only the TOP-LEVEL children of the doc: the editor schema keeps
// headings at the document root (they can't nest inside lists/tables in any
// content the pipeline emits), so doc.forEach is sufficient and cheap.
import type { Node as PMNode } from "@tiptap/pm/model";

export interface OutlineEntry {
  /** Heading text; "(untitled)" when the heading is empty. */
  title: string;
  /** 1 = chapter (H1), 2 = section (H2). */
  level: number;
  /**
   * A position INSIDE the heading node (offset + 1), valid as a
   * setTextSelection target so clicking an entry puts the caret in the
   * heading itself.
   */
  pos: number;
}

export function extractOutline(doc: PMNode): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  doc.forEach((node, offset) => {
    if (node.type.name !== "heading") return;
    const level = node.attrs.level as number;
    if (level !== 1 && level !== 2) return;
    entries.push({
      title: node.textContent || "(untitled)",
      level,
      pos: offset + 1,
    });
  });
  return entries;
}
