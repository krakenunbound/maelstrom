import type { Block, FontProfile, Line, StyledSpan, TableCell } from "./types";
import { isBoldName, isItalicName } from "./profile";

const wrapCells = (row: StyledSpan[][]): TableCell[] => row.map((spans) => ({ spans }));

export type TableBlock = Extract<Block, { type: "table" }>;

const COL_TOL = 6;        // x-cluster tolerance (pts)
const MIN_ROWS = 3;       // minimum grid lines to call it a table
const MIN_COLS = 2;
const MIN_GAP = 12;       // x-gap (frag end -> next frag start) that separates cells
const ALIGN_RATIO = 0.7;  // share of run lines that must start at the first column

/** Find grid-aligned line runs and rebuild them as tables. Returns tables + untouched lines. */
export function extractTables(lines: Line[], profile: FontProfile):
    { tables: TableBlock[]; rest: Line[] } {
  const tables: TableBlock[] = [];
  const rest: Line[] = [];
  let i = 0;
  while (i < lines.length) {
    const run = growGridRun(lines, i, profile);
    if (run) {
      tables.push(buildTable(lines.slice(i, run.end), run.cols));
      i = run.end;
    } else {
      rest.push(lines[i]); i++;
    }
  }
  return { tables, rest };
}

const isWs = (text: string) => text.trim() === "";

/** Fragments that carry cell content — whitespace-only runs sit flush against
 * their cell and would otherwise seed phantom columns. */
const contentFrags = (l: Line) => l.frags.filter(fr => !isWs(fr.text));

/** Number of cell-like segments: content fragments separated by wide x-gaps. */
function gapSegments(l: Line): number {
  const frags = contentFrags(l);
  if (frags.length === 0) return 0;
  let segs = 1;
  for (let k = 1; k < frags.length; k++) {
    const prev = frags[k - 1];
    if (frags[k].x - (prev.x + prev.width) > MIN_GAP) segs++;
  }
  return segs;
}

function startColumn(fr: { x: number }, cols: number[]): number {
  let c = 0;
  for (let k = 0; k < cols.length; k++) if (fr.x >= cols[k] - COL_TOL) c = k;
  return c;
}

function columnTexts(l: Line, cols: number[]): string[] {
  const texts = cols.map(() => "");
  for (const fr of contentFrags(l)) {
    const col = startColumn(fr, cols);
    texts[col] = `${texts[col]} ${fr.text.trim()}`.trim();
  }
  return texts.map((text) => text.replace(/\s+/g, " "));
}

function hasBoldHeaderLine(lines: Line[], cols: number[]): boolean {
  return lines.slice(0, 2).some((line) => {
    const frags = contentFrags(line);
    const filled = columnTexts(line, cols).filter(Boolean).length;
    return filled === cols.length && frags.length > 0 && frags.every((fr) => isBoldName(fr.font));
  });
}

function looksLikeProseSegment(text: string): boolean {
  const t = text.trim();
  return (
    t.length >= 16 &&
    /[a-z]/.test(t) &&
    /\s/.test(t) &&
    (/[.,;:?!]/.test(t) ||
      /\b(a|an|the|and|or|but|with|without|in|on|of|to|from|that|this|may|can|is|are|be|both|low|high)\b/i.test(t))
  );
}

function looksLikeCompactTableCell(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^[+\-–—\d\s/.,()]+$/.test(t)) return true;
  if (/^\d+(st|nd|rd|th)$/i.test(t)) return true;
  if (t.length <= 18 && !/[.!?]$/.test(t)) return true;
  return /^[A-Z][A-Za-z0-9+/-]*(?:\s+[A-Z][A-Za-z0-9+/-]*){0,3}$/.test(t) && t.length <= 32;
}

function hasCompactTwoColumnTableShape(lines: Line[], cols: number[]): boolean {
  const rows = lines.map((line) => columnTexts(line, cols));
  const populatedRows = rows.filter((row) => row.some(Boolean));
  if (populatedRows.length < MIN_ROWS) return false;
  const pairedRows = populatedRows.filter((row) => row.every(Boolean)).length;
  const cells = populatedRows.flatMap((row) => row.filter(Boolean));
  if (cells.length < 4) return false;
  const compactCells = cells.filter(looksLikeCompactTableCell).length;
  const proseCells = cells.filter(looksLikeProseSegment).length;
  return (
    pairedRows >= Math.max(2, populatedRows.length * 0.6) &&
    compactCells >= Math.max(4, cells.length * 0.7) &&
    proseCells <= Math.max(1, cells.length * 0.25)
  );
}

function shouldRejectTwoColumnTable(lines: Line[], cols: number[]): boolean {
  if (cols.length !== 2) return false;
  if (hasBoldHeaderLine(lines, cols) || hasCompactTwoColumnTableShape(lines, cols)) return false;
  // Fallback extraction has no caption context. Ambiguous two-column bands stay prose.
  return true;
}

/** Tabular = set in a known table font, or visibly column-gapped. Mere
 * fragment count is NOT enough — prose lines routinely split into several
 * fragments with ordinary word gaps. */
const isTabular = (l: Line, profile: FontProfile) =>
  l.frags.some(fr => profile.tableFonts.includes(fr.font)) ||
  gapSegments(l) >= MIN_COLS;

function growGridRun(lines: Line[], i: number, profile: FontProfile):
    { end: number; cols: number[] } | null {
  if (!isTabular(lines[i], profile)) return null;
  let end = i;
  while (end < lines.length && isTabular(lines[end], profile)) end++;
  if (end - i < MIN_ROWS) return null;
  let slice = lines.slice(i, end);
  let cols = clusterColumns(slice);
  if (cols.length < MIN_COLS) return null;
  if (shouldRejectTwoColumnTable(slice, cols)) return null;
  // Line.x includes whitespace fragments; align against the first CONTENT
  // fragment, consistent with clusterColumns.
  const startsAtCol0 = (l: Line) => {
    const frags = contentFrags(l);
    return frags.length > 0 && Math.abs(frags[0].x - cols[0]) <= COL_TOL;
  };
  const isRowLike = (l: Line) => startsAtCol0(l) || l.frags.length === 1;
  // The font/gap run is maximal, so misaligned trailing lines (e.g. notes set
  // in the table font) can drag the alignment ratio below threshold and
  // reject a genuine table outright. Back the tail off first — trimmed lines
  // flow to `rest` since the caller only consumes up to `end`. Trimming uses
  // cols from the full slice (good enough to spot misalignment), then cols
  // are recomputed once from the trimmed slice.
  let len = slice.length;
  while (len > 0 && !isRowLike(slice[len - 1])) len--;
  if (len < slice.length) {
    if (len < MIN_ROWS) return null;
    end = i + len;
    slice = slice.slice(0, len);
    cols = clusterColumns(slice);
    if (cols.length < MIN_COLS) return null;
    if (shouldRejectTwoColumnTable(slice, cols)) return null;
  }
  const aligned = slice.filter(isRowLike).length;
  if (aligned / slice.length < ALIGN_RATIO) return null;
  return { end, cols };
}

// TODO: start-x clustering cannot form clusters for right-aligned columns
// (x varies with content width); such fragments currently merge leftward.
// Fix would be end-x clustering or gap-splitting on sorted xs.
function clusterColumns(lines: Line[]): number[] {
  const xs = lines.flatMap(l => contentFrags(l).map(fr => fr.x)).sort((a, b) => a - b);
  const cols: { x: number; n: number }[] = [];
  for (const x of xs) {
    const c = cols.find(c => Math.abs(c.x - x) <= COL_TOL);
    if (c) { c.x = (c.x * c.n + x) / (c.n + 1); c.n++; }
    else cols.push({ x, n: 1 });
  }
  return cols
    .filter(c => c.n >= Math.max(2, lines.length / 3))
    .map(c => c.x)
    .sort((a, b) => a - b);
}

const isHeaderRow = (row: StyledSpan[][]) =>
  row.some(c => c.length > 0) && row.every(c => c.every(s => s.bold));

function buildTable(lines: Line[], cols: number[]): TableBlock {
  const rows: StyledSpan[][][] = [];
  for (const line of lines) {
    const cells: StyledSpan[][] = cols.map(() => []);
    for (const fr of line.frags) {
      // A fragment left of every detected column belongs to an x-cluster the
      // count threshold rejected (e.g. a stray footnote marker). Mixing it
      // into cell 0 would corrupt the cell and defeat wrapped-row detection
      // (which keys on cell 0 being empty) — skip it instead.
      if (fr.x < cols[0] - COL_TOL) continue;
      let ci = 0;
      for (let k = 0; k < cols.length; k++) if (fr.x >= cols[k] - COL_TOL) ci = k;
      const span: StyledSpan = { text: fr.text.trim() };
      if (isBoldName(fr.font)) span.bold = true;
      if (isItalicName(fr.font)) span.italic = true;
      if (span.text) cells[ci].push(span);
    }
    // A line whose first column is empty is a wrapped continuation of the row
    // above — append its cell content there.
    if (cells[0].length === 0 && rows.length > 0) {
      const prev = rows[rows.length - 1];
      cells.forEach((cell, k) => { if (cell.length) prev[k].push(...cell); });
    } else {
      rows.push(cells);
    }
  }
  // Leading all-bold rows form the header. Multi-line headers (e.g. "Base" /
  // "Attack Bonus" stacked) merge cell-wise into one header row.
  let headerRows = 0;
  while (headerRows < rows.length - 1 && isHeaderRow(rows[headerRows])) headerRows++;
  if (headerRows > 0) {
    const header: StyledSpan[][] = cols.map(() => []);
    for (const row of rows.slice(0, headerRows)) {
      row.forEach((cell, k) => header[k].push(...cell));
    }
    return { type: "table", header: wrapCells(header), rows: rows.slice(headerRows).map(wrapCells) };
  }
  return { type: "table", rows: rows.map(wrapCells) };
}
