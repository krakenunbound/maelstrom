import type { Block, FontProfile, Fragment, Line, StyledSpan, TableCell } from "./types";
import { assembleLines, lineText, median, domSize } from "./lines";
import { isBoldName, isItalicName } from "./profile";

/**
 * Table-FIRST detection. Runs on the whole selection BEFORE column splitting,
 * because detectColumns shreds a table (each table column becomes a reading
 * column → column-major output). Finds table bands by row geometry, assigns
 * cells by x/y coordinate (row-major), and captures the caption line above and
 * footnote lines below. Returns the table regions (caption + table + footnote
 * blocks, with their y-range) and the fragments NOT consumed, for the normal
 * prose pipeline.
 */

const MIN_GAP = 12;       // x-gap (frag end → next frag start) separating cells
const MIN_COLS = 2;       // a tabular row needs at least this many cell segments
const MIN_ROWS = 3;       // minimum data rows to call a band a table
const COL_TOL = 6;        // x-cluster tolerance (pts)
const SUP_SUB_MAX = 0.78; // size ratio vs row body that allows super/subscript
const SHIFT_MIN = 1.5;    // baseline shift (pts) for super/subscript

export interface TableRegion {
  yTop: number;
  yBottom: number;
  blocks: Block[];
}

const isWs = (t: string) => t.trim() === "";
const contentFrags = (l: Line) => l.frags.filter((fr) => !isWs(fr.text));

/** Cell-like segment count: content fragments separated by wide x-gaps. */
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

/** A row that visibly splits into columns (or is set in a known table font). */
function isTabularRow(l: Line, profile: FontProfile): boolean {
  return (
    gapSegments(l) >= MIN_COLS ||
    l.frags.some((fr) => profile.tableFonts.includes(fr.font))
  );
}

/** Column positions via GAP-based splitting of fragment start-x. Splitting on
 * wide x-gaps (rather than mean-merging within a fixed tolerance) is robust to
 * centered/right-aligned columns whose start-x drifts with content width — the
 * failure the old start-x clustering hit (a centered value column would scatter
 * and a header-only column would be dropped). Returns each column's left edge. */
function clusterColumns(lines: Line[]): number[] {
  const xs = lines.flatMap((l) => contentFrags(l).map((fr) => fr.x)).sort((a, b) => a - b);
  if (xs.length === 0) return [];
  const groups: number[][] = [[xs[0]]];
  for (let k = 1; k < xs.length; k++) {
    if (xs[k] - xs[k - 1] > MIN_GAP) groups.push([xs[k]]);
    else groups[groups.length - 1].push(xs[k]);
  }
  return groups
    .filter((g) => g.length >= Math.max(2, lines.length / 3))
    .map((g) => g[0]);
}

/** Build styled spans for one cell's fragments, with sup/sub from geometry.
 * `stripLeaders` (for spanning cells) trims the decorative dash runs that the
 * source draws around centered spanning text ("—— Can't cast… ——"). */
function cellSpans(frags: Fragment[], bodySize: number, stripLeaders = false): StyledSpan[] {
  if (frags.length === 0) return [];
  const baselineYs = frags.filter((fr) => fr.size > bodySize * SUP_SUB_MAX).map((fr) => fr.y);
  const baseline = baselineYs.length ? median(baselineYs) : frags[0].y;
  const spans: StyledSpan[] = [];
  for (const fr of frags) {
    const text = fr.text.trim();
    if (!text) continue;
    // Decorative leader runs (—————) are filler, not data — drop them. A lone
    // "—"/"–" is kept: it's the document's empty-cell marker.
    if (/^[—–-]{3,}$/.test(text)) continue;
    const span: StyledSpan = { text };
    if (isBoldName(fr.font)) span.bold = true;
    if (isItalicName(fr.font)) span.italic = true;
    const small = fr.size <= bodySize * SUP_SUB_MAX;
    if (small && baseline - fr.y >= SHIFT_MIN) span.sup = true;
    else if (small && fr.y - baseline >= SHIFT_MIN) span.sub = true;
    spans.push(span);
  }
  const out = mergeAdjacent(spans);
  if (stripLeaders && out.length > 0) {
    out[0] = { ...out[0], text: out[0].text.replace(/^\s*[—–-]{2,}\s*/, "") };
    const last = out.length - 1;
    out[last] = { ...out[last], text: out[last].text.replace(/\s*[—–-]{2,}\s*$/, "") };
    return out.filter((s) => s.text.trim() !== "");
  }
  return out;
}

/** Strip leading/trailing decorative dash RUNS (3+) from a caption/super-header
 * string, keeping the real title (a single "1–1" dash is untouched). */
const cleanLeaders = (t: string) =>
  t.replace(/^\s*[—–-]{3,}\s*/, "").replace(/\s*[—–-]{3,}\s*$/, "").trim();

const sameStyle = (a: StyledSpan, b: StyledSpan) =>
  !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.sup === !!b.sup && !!a.sub === !!b.sub;

function mergeAdjacent(spans: StyledSpan[]): StyledSpan[] {
  const out: StyledSpan[] = [];
  for (const s of spans) {
    const prev = out[out.length - 1];
    // Join adjacent same-style spans with a space (cell fragments are words).
    if (prev && sameStyle(prev, s)) prev.text += (prev.text.endsWith(" ") ? "" : " ") + s.text;
    else out.push({ ...s });
  }
  return out;
}

const isHeaderRow = (row: TableCell[]) =>
  row.some((c) => c.spans.length > 0) && row.every((c) => c.spans.every((s) => s.bold));

/** A row as a sparse map: startColumn → { fragments, the last column it spans }. */
type RowBuckets = Map<number, { frags: Fragment[]; endCol: number }>;

/** Column a fragment STARTS in. */
function startColumn(fr: Fragment, cols: number[]): number {
  let c = 0;
  for (let k = 0; k < cols.length; k++) if (fr.x >= cols[k] - COL_TOL) c = k;
  return c;
}

/** Last column a fragment's right edge REACHES (≥ start). A fragment that
 * clearly extends past later column starts is a spanning cell. */
function endColumn(fr: Fragment, cols: number[], start: number): number {
  let c = start;
  const right = fr.x + fr.width;
  for (let k = start; k < cols.length; k++) if (cols[k] < right - COL_TOL) c = k;
  return c;
}

/** Assign each line's fragments to columns by x (detecting multi-column spans),
 * merge wrapped continuation rows (no content in the first column) into the row
 * above, then split off leading bold rows as the header. */
function buildTableBlock(lines: Line[], cols: number[], bodySize: number): Block {
  const rowsB: RowBuckets[] = [];
  for (const line of lines) {
    const buckets: RowBuckets = new Map();
    for (const fr of line.frags) {
      if (isWs(fr.text)) continue;
      if (/^[—–-]{3,}$/.test(fr.text.trim())) continue; // pure leader run
      if (fr.x < cols[0] - COL_TOL) continue; // left of every column: stray marker
      const start = startColumn(fr, cols);
      const end = endColumn(fr, cols, start);
      const b = buckets.get(start);
      if (b) {
        b.frags.push(fr);
        b.endCol = Math.max(b.endCol, end);
      } else buckets.set(start, { frags: [fr], endCol: end });
    }
    // Continuation line (nothing in column 0): merge its buckets into the row above.
    if (!buckets.has(0) && rowsB.length > 0 && buckets.size > 0) {
      const prev = rowsB[rowsB.length - 1];
      for (const [c, b] of buckets) {
        const pb = prev.get(c);
        if (pb) {
          pb.frags.push(...b.frags);
          pb.endCol = Math.max(pb.endCol, b.endCol);
        } else prev.set(c, b);
      }
    } else if (buckets.size > 0) {
      rowsB.push(buckets);
    }
  }

  // Walk columns left→right, emitting a cell at each occupied column with the
  // colSpan it covers, and an empty cell at each gap.
  const toCells = (buckets: RowBuckets): TableCell[] => {
    const cells: TableCell[] = [];
    let col = 0;
    while (col < cols.length) {
      const b = buckets.get(col);
      if (b) {
        const span = Math.max(1, b.endCol - col + 1);
        cells.push({
          spans: cellSpans(b.frags, bodySize, span > 1),
          ...(span > 1 ? { colSpan: span } : {}),
        });
        col = b.endCol + 1;
      } else {
        cells.push({ spans: [] });
        col++;
      }
    }
    return cells;
  };
  const rows = rowsB.map(toCells);

  let headerRows = 0;
  while (headerRows < rows.length - 1 && isHeaderRow(rows[headerRows])) headerRows++;
  if (headerRows > 0) {
    return { type: "table", header: mergeHeaderRows(rows.slice(0, headerRows)), rows: rows.slice(headerRows) };
  }
  return { type: "table", rows };
}

function buildTableBlockWithExtraHeaders(
  lines: Line[],
  cols: number[],
  bodySize: number,
  headerRows: TableCell[][],
): Block {
  const table = buildTableBlock(lines, cols, bodySize) as Extract<Block, { type: "table" }>;
  return headerRows.length ? { ...table, headerRows } : table;
}

/** Merge stacked multi-line header rows cell-wise by position (e.g. "Average"
 * over "Strength" → one "Average Strength" header cell). */
function mergeHeaderRows(rows: TableCell[][]): TableCell[] {
  if (rows.length === 1) return rows[0];
  const width = Math.max(...rows.map((r) => r.length));
  const out: TableCell[] = [];
  for (let k = 0; k < width; k++) {
    const spans: StyledSpan[] = [];
    let colSpan: number | undefined;
    for (const r of rows) {
      const c = r[k];
      if (c) {
        spans.push(...c.spans);
        colSpan = colSpan ?? c.colSpan;
      }
    }
    out.push({ spans, ...(colSpan ? { colSpan } : {}) });
  }
  return out;
}

/** A caption line sits directly above the table, short, and is visibly bigger
 * or bolder than the table body (e.g. "Table 2–1: …", "Average Strength Scores"). */
function isCaptionLine(l: Line, bodySize: number): boolean {
  const frags = contentFrags(l);
  if (frags.length === 0 || gapSegments(l) >= MIN_COLS) return false;
  const bigger = domSize(l) >= bodySize + 1;
  const bold = frags.every((fr) => isBoldName(fr.font));
  return bigger || bold || /^table\s+\d+[–-]\d+/i.test(lineText(l));
}

/** A footnote line: single full-width segment, starting with a digit (the
 * superscript marker) OR a lowercase continuation of one. */
function isFootnoteStart(l: Line): boolean {
  return gapSegments(l) <= 1 && /^\d+\s/.test(lineText(l));
}

function isLeaderSuperHeader(l: Line): boolean {
  const text = lineText(l).trim();
  return /[—–-]{5,}/.test(text) && cleanLeaders(text) !== "" && !/^table\s+\d+[–-]\d+/i.test(text);
}

function leaderSuperHeaderRow(l: Line, cols: number[]): TableCell[] | null {
  const label = cleanLeaders(lineText(l));
  if (!label || cols.length < MIN_COLS) return null;
  const frags = contentFrags(l).filter((fr) => fr.x >= cols[0] - COL_TOL);
  if (frags.length === 0) return null;
  let start = cols.length - 1;
  let end = 0;
  for (const fr of frags) {
    const s = startColumn(fr, cols);
    start = Math.min(start, s);
    end = Math.max(end, endColumn(fr, cols, s));
  }
  const cells: TableCell[] = [];
  for (let c = 0; c < cols.length; c++) {
    if (c < start || c > end) {
      cells.push({ spans: [] });
      continue;
    }
    const span = end - start + 1;
    cells.push({
      spans: [{ text: label, bold: contentFrags(l).some((fr) => isBoldName(fr.font)) }],
      ...(span > 1 ? { colSpan: span } : {}),
    });
    c = end;
  }
  return cells.length ? cells : null;
}

function isTrailingTableNote(l: Line, seedX: number, startedRows: number): boolean {
  if (startedRows < MIN_ROWS || gapSegments(l) > 1) return false;
  const frags = contentFrags(l);
  if (frags.length === 0 || frags[0].x > seedX + COL_TOL) return false;
  const text = lineText(l).trim();
  // Keep the PHB's trailing "etc...." continuation marker out of the table
  // without splitting ordinary left-aligned two-column prose into false tables.
  return /^etc\.{0,6}$/i.test(text.replace(/\s+/g, ""));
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

function shouldRejectTwoColumnTable(lines: Line[], cols: number[], strictCaption: boolean): boolean {
  if (cols.length !== 2 || strictCaption) return false;
  if (hasBoldHeaderLine(lines, cols) || hasCompactTwoColumnTableShape(lines, cols)) return false;
  // Two-column material is ambiguous. Unless it has a caption, a bold header,
  // or compact cell-like content, keep it as prose instead of risking damage.
  return true;
}

/** Find table bands and build their blocks. */
export function findTableRegions(
  frags: Fragment[],
  profile: FontProfile,
): { regions: TableRegion[]; remaining: Fragment[] } {
  const lines = assembleLines(frags);
  const regions: TableRegion[] = [];
  const consumed = new Set<Line>();

  let i = 0;
  while (i < lines.length) {
    const seedText = lineText(lines[i]).trim();
    if (/^table\s+\d+[–-]\d+/i.test(seedText) || isLeaderSuperHeader(lines[i])) {
      i++;
      continue;
    }
    if (!isTabularRow(lines[i], profile)) {
      i++;
      continue;
    }
    // Grow the band from the first tabular row (the header). Absorb wrapped
    // continuation lines (single segment, indented past the first column,
    // body-sized) so they don't break the run, and resume across later tabular
    // rows. Stop at a footnote marker or a clearly non-table line (prose).
    const seedX = lines[i].x;
    const seedSize = domSize(lines[i]);
    let end = i + 1;
    while (end < lines.length) {
      const l = lines[end];
      if (isFootnoteStart(l)) break;
      if (isTrailingTableNote(l, seedX, end - i)) break;
      if (isTabularRow(l, profile)) {
        end++;
        continue;
      }
      const cf = contentFrags(l);
      const indented = cf.length > 0 && cf[0].x > seedX + COL_TOL;
      if (gapSegments(l) <= 1 && indented && domSize(l) <= seedSize + 0.5) {
        end++;
        continue;
      }
      break;
    }
    const band = lines.slice(i, end);
    const bodySize = median(band.flatMap((l) => contentFrags(l).map((fr) => fr.size)));

    const cols = clusterColumns(band);
    // GATE — reject two-column prose, which assembleLines merges into wide
    // 2-segment "rows" that look tabular. A real table has a table font, a
    // strict "Table N–N" caption, or ≥3 aligned columns; body-font two-column
    // prose has none of these.
    const content = band.flatMap((l) => contentFrags(l));
    const tableFontFrac = content.length
      ? content.filter((fr) => profile.tableFonts.includes(fr.font)).length / content.length
      : 0;
    const hasTableFont = tableFontFrac > 0.5; // MAJORITY, not a stray fragment
    const prevLine = lines[i - 1];
    const strictCaption =
      !!prevLine && /^table\s+\d+[–-]\d+/i.test(lineText(prevLine));
    if (shouldRejectTwoColumnTable(band, cols, strictCaption)) {
      i = end;
      continue;
    }
    const looksTabular = hasTableFont || strictCaption || cols.length >= 3;
    if (band.length < MIN_ROWS || cols.length < MIN_COLS || !looksTabular) {
      i = end;
      continue;
    }

    const blocks: Block[] = [];
    let yTop = band[0].y;
    // Caption: walk up to 3 lines, skipping decorative dash-leader super-headers
    // (consumed so they don't render as stray prose), and prefer a real
    // "Table N–N:" title; otherwise use the nearest caption-like line.
    let captionLine: Line | undefined;
    const skipped: Line[] = [];
    for (let k = i - 1; k >= 0 && k >= i - 3; k--) {
      const l = lines[k];
      if (consumed.has(l)) break;
      const t = lineText(l).trim();
      if (/^table\s+\d+[–-]\d+/i.test(t)) {
        captionLine = l;
        break;
      }
      if (/[—–-]{5,}/.test(t) || isCaptionLine(l, bodySize)) {
        skipped.push(l);
        continue;
      }
      break;
    }
    if (!captionLine) captionLine = skipped.find((l) => !isLeaderSuperHeader(l));
    if (captionLine) {
      blocks.push({ type: "paragraph", spans: [{ text: cleanLeaders(lineText(captionLine)), bold: true }] });
      consumed.add(captionLine);
      yTop = captionLine.y;
    }
    const extraHeaderRows = skipped
      .filter(isLeaderSuperHeader)
      .reverse()
      .map((l) => leaderSuperHeaderRow(l, cols))
      .filter((row): row is TableCell[] => row !== null);
    for (const s of skipped) {
      consumed.add(s);
      yTop = Math.min(yTop, s.y);
    }
    blocks.push(buildTableBlockWithExtraHeaders(band, cols, bodySize, extraHeaderRows));
    // Footnotes: consecutive lines below starting at a footnote marker, plus
    // their wrapped continuations (single-segment, body-sized) until a heading.
    let yBottom = band[band.length - 1].y;
    let k = end;
    if (k < lines.length && isFootnoteStart(lines[k])) {
      const noteLines: Line[] = [];
      noteLines.push(lines[k]);
      yBottom = lines[k].y;
      k++;
      while (k < lines.length) {
        const l = lines[k];
        if (gapSegments(l) <= 1 && domSize(l) <= bodySize + 0.5 && contentFrags(l).length > 0) {
          noteLines.push(l);
          yBottom = l.y;
          k++;
        } else break;
      }
      for (const nl of noteLines) {
        blocks.push({ type: "paragraph", spans: cellSpans(nl.frags, bodySize) });
      }
      end = k;
    }

    regions.push({ yTop, yBottom, blocks });
    for (const l of lines.slice(i, end)) consumed.add(l);
    i = end;
  }

  const remaining = frags.filter((fr) => {
    for (const l of consumed) if (l.frags.includes(fr)) return false;
    return true;
  });
  return { regions, remaining };
}
