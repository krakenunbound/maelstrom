import type { Fragment, FontProfile } from "./pipeline/types";
import type { Rule } from "./pipeline/rules";
import { recompose } from "./pipeline";
import { detectColumns } from "./pipeline/columns";
import { assembleLines, lineText } from "./pipeline/lines";

/**
 * Build insertable TipTap content from a selection. Returns null when the
 * pipeline produced nothing (e.g. empty/whitespace selection, or an
 * all-marginalia selection that stripMarginalia ate entirely). Also returns
 * the plain text for the never-destructive fallback buffer: even if the
 * structured recompose mangles something, the raw reading-order text of every
 * send is recoverable via "Paste last as plain text".
 */
export function buildInsertable(
  frags: Fragment[],
  profile: FontProfile,
  rules?: Rule[],
): { content: Record<string, unknown>[]; plainText: string } | null {
  if (frags.length === 0) return null;
  const doc = recompose(frags, profile, { rules, detectTables: false });
  // recompose returns {type:"doc", content:[...]} — TipTap's insertContent /
  // insertContentAt accept a node ARRAY directly, so we hand back doc.content.
  const content = (doc.content ?? []) as Record<string, unknown>[];
  if (content.length === 0) return null;
  return { content, plainText: selectionPlainText(frags) };
}

/**
 * Fragments joined in reading order as plain text, one line per visual line,
 * columns in left-to-right order. Reuses the pipeline's column/line stages so
 * the fallback text follows the same reading order as the structured output —
 * but skips paragraph assembly, classification, and marginalia stripping on
 * purpose: the fallback must be NEVER destructive, so it renders everything
 * the user selected.
 */
export function selectionPlainText(frags: Fragment[]): string {
  const lines: string[] = [];
  const placed = new Set<Fragment>();
  for (const column of detectColumns(frags)) {
    for (const fr of column) placed.add(fr);
    for (const line of assembleLines(column)) {
      const text = lineText(line);
      if (text) lines.push(text);
    }
  }
  // detectColumns can orphan sliver-band fragments that fall between columns
  // (e.g. gutter marginalia caught by a region selection). Never-destructive
  // means EVERYTHING the user selected renders — append orphans at the end.
  const orphans = frags.filter((fr) => !placed.has(fr));
  for (const line of assembleLines(orphans)) {
    const text = lineText(line);
    if (text) lines.push(text);
  }
  return lines.join("\n");
}

/**
 * Render a plain-text buffer entry as TipTap paragraph nodes (one per
 * non-empty line) for "Paste last as plain text". No marks, no structure —
 * that is the point of the fallback.
 */
export function plainTextToParagraphs(text: string): Record<string, unknown>[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => ({
      type: "paragraph",
      content: [{ type: "text", text: line }],
    }));
}

/** Ring buffer size for the plain-text fallback (last N sends kept). */
export const PLAIN_TEXT_BUFFER_SIZE = 10;

/** Push a send's plain text onto the front of the ring buffer (most recent
 * first), dropping the oldest beyond PLAIN_TEXT_BUFFER_SIZE. Pure — App uses
 * it inside a setState updater. */
export function pushPlainText(buffer: string[], plainText: string): string[] {
  return [plainText, ...buffer].slice(0, PLAIN_TEXT_BUFFER_SIZE);
}
