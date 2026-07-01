import type { Block, ParagraphAttrs, StyledSpan, TableCell } from "./types";

type TT = Record<string, any>;

function marks(s: StyledSpan): TT[] | undefined {
  const m: TT[] = [];
  if (s.bold) m.push({ type: "bold" });
  if (s.italic) m.push({ type: "italic" });
  if (s.sup) m.push({ type: "superscript" });
  if (s.sub) m.push({ type: "subscript" });
  return m.length ? m : undefined;
}

/** Scrub extractor junk that must never reach editor text: pdfjs delivers
 * symbol-font glyphs (e.g. PHB bullets) as control chars like U+0001, and
 * other extractors render the same glyphs as "(cid:n)". Most markers are
 * stripped by the list stage; this is the last line of defense for glyphs in
 * non-list contexts (headings, table cells, stray prose). Tabs/newlines are
 * kept; doubled spaces left by a removal are collapsed. */
const scrub = (text: string) =>
  text
    .replace(/\(cid:\d+\)/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B-\u001F]/g, "")
    .replace(/ {2,}/g, " ");

const textNodes = (spans: StyledSpan[]): TT[] =>
  spans
    .map(s => ({ ...s, text: scrub(s.text) }))
    .filter(s => s.text !== "")
    .map(s => ({ type: "text", text: s.text, marks: marks(s) }));

const paragraph = (spans: StyledSpan[], attrs?: ParagraphAttrs): TT => ({
  type: "paragraph",
  ...(attrs ? { attrs } : {}),
  content: textNodes(spans),
});

/** One table cell. Multi-fragment cells (wrapped rows merge fragment spans
 * into one cell) join with single spaces so words don't run together. A
 * colSpan > 1 is emitted as the prosemirror-tables `colspan` attribute. */
function cell(c: TableCell, header: boolean): TT {
  const joined: StyledSpan[] = [];
  for (const s of c.spans) {
    const prev = joined[joined.length - 1];
    if (prev && !prev.text.endsWith(" ") && !s.text.startsWith(" ")) prev.text += " ";
    joined.push({ ...s });
  }
  const node: TT = { type: header ? "tableHeader" : "tableCell", content: [paragraph(joined)] };
  if (c.colSpan && c.colSpan > 1) node.attrs = { colspan: c.colSpan };
  return node;
}

const emptyCell = (): TableCell => ({ spans: [] });
const rowSpan = (cells: TableCell[]) => cells.reduce((n, c) => n + (c.colSpan ?? 1), 0);

/** TipTap requires every row of a table to cover the same number of columns
 * (counting colSpans) — pad short rows with empty single cells up to the widest
 * total span. */
function tableNode(b: Extract<Block, { type: "table" }>): TT {
  const raw: { cells: TableCell[]; header: boolean }[] = [];
  for (const headerRow of b.headerRows ?? []) raw.push({ cells: headerRow, header: true });
  if (b.header) raw.push({ cells: b.header, header: true });
  for (const r of b.rows) raw.push({ cells: r, header: false });
  const width = raw.reduce((w, r) => Math.max(w, rowSpan(r.cells)), 0);
  const rows = raw.map(r => ({
    type: "tableRow",
    content: [
      ...r.cells.map(c => cell(c, r.header)),
      ...Array.from({ length: width - rowSpan(r.cells) }, () => cell(emptyCell(), r.header)),
    ],
  }));
  return { type: "table", content: rows };
}

/** Convert pipeline blocks to a TipTap document JSON. */
export function toTipTap(blocks: Block[]): TT {
  const content: TT[] = [];
  for (const b of blocks) {
    if (b.type === "paragraph") content.push(paragraph(b.spans, b.attrs));
    else if (b.type === "heading")
      content.push({ type: "heading", attrs: { level: b.level }, content: textNodes(b.spans) });
    else if (b.type === "bulletList" || b.type === "orderedList")
      content.push({
        type: b.type,
        // Carry the original first number so an ordered list starting at >1
        // (e.g. a second column 30–55) keeps its numbering.
        ...(b.type === "orderedList" && b.start && b.start > 1 ? { attrs: { start: b.start } } : {}),
        content: b.items.map(item => ({ type: "listItem", content: [paragraph(item)] })),
      });
    else if (b.type === "table") content.push(tableNode(b));
  }
  // Drop paragraphs/headings whose text scrubbed away entirely. Tables and
  // lists must NOT be filtered here — a table's rows live deeper than
  // `content[0]` and an empty padded cell is still a valid cell.
  return {
    type: "doc",
    content: content.filter(n =>
      (n.type !== "paragraph" && n.type !== "heading") || n.content.length > 0),
  };
}
