import { assembleLines } from "./pipeline/lines";
import { extractTables } from "./pipeline/tables";
import type { FontProfile, Fragment } from "./pipeline/types";
import { toTipTap } from "./pipeline/serialize";

export type TableInsertNode = Record<string, unknown>;

export interface ParsedTable {
  content: TableInsertNode[];
  rows: number;
  cols: number;
}

interface ParseTableOptions {
  firstRowHeader?: boolean;
}

const cleanCell = (text: string) => text.replace(/\s+/g, " ").trim();

const isBorderLine = (line: string) => /^[+\-=|:.\s]+$/.test(line) && /[-=]/.test(line);

/** A line carries an explicit column delimiter the user typed (Tab or pipe). */
const hasColumnDelimiter = (line: string) => line.includes("\t") || line.includes("|");

/** Fold wrapped continuation lines back into their row. When the user marks
 * columns with an explicit Tab/pipe delimiter, an INTERIOR line that has NO
 * delimiter is a wrapped continuation of the row above (the PDF broke a long
 * last-column cell across visual lines), so append it to that row. "Interior"
 * = before the last delimited row: text before the first delimited row stays a
 * leading paragraph, and trailing delimiter-less lines stay paragraphs too (so
 * a closing note after the table is preserved, not glued onto the last row).
 * Only runs when an explicit delimiter is present, so space-aligned/heuristic
 * layouts are untouched. */
function mergeWrappedDelimitedLines(lines: string[]): string[] {
  let lastDelim = -1;
  for (let i = 0; i < lines.length; i++) if (hasColumnDelimiter(lines[i])) lastDelim = i;
  if (lastDelim < 0) return lines;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = out[out.length - 1];
    if (i < lastDelim && prev !== undefined && hasColumnDelimiter(prev) && !hasColumnDelimiter(line)) {
      out[out.length - 1] = `${prev} ${line}`;
    } else {
      out.push(line);
    }
  }
  return out;
}

const isCaptionLine = (line: string) => /^table\s+\d+[\-–]\d+\s*:/i.test(line.trim());

const PASTED_FONT = "PastedTable-Regular";
const PASTED_BOLD_FONT = "PastedTable-Bold";
const PASTED_CELL_WIDTH = 82;
const PASTED_ROW_HEIGHT = 12;
const PASTED_TEXT_SIZE = 9;

function splitRow(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed.includes("\t")) {
    return trimmed.split("\t").map(cleanCell);
  }
  if (trimmed.includes("|")) {
    return trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/\s*\|\s*/)
      .map(cleanCell);
  }
  const spaced = trimmed.split(/\s{2,}/).map(cleanCell);
  return spaced.length > 1 ? spaced : [cleanCell(trimmed)];
}

function textNode(text: string): TableInsertNode[] {
  return text ? [{ type: "text", text }] : [];
}

function paragraph(text: string): TableInsertNode {
  return { type: "paragraph", content: textNode(text) };
}

function stripCellHtml(text: string): string {
  return cleanCell(decodeHtml(text.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")));
}

function cellInlineNodes(text: string): TableInsertNode[] {
  const nodes: TableInsertNode[] = [];
  const pattern = /<(sup|sub)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const before = stripCellHtml(text.slice(lastIndex, index));
    if (before) nodes.push({ type: "text", text: before });

    const markedText = stripCellHtml(match[2]);
    if (markedText) {
      nodes.push({
        type: "text",
        text: markedText,
        marks: [{ type: match[1].toLowerCase() === "sup" ? "superscript" : "subscript" }],
      });
    }
    lastIndex = index + match[0].length;
  }

  const after = stripCellHtml(text.slice(lastIndex));
  if (after) nodes.push({ type: "text", text: after });
  return nodes;
}

function cellParagraph(text: string): TableInsertNode {
  return { type: "paragraph", content: cellInlineNodes(text) };
}

function tableCell(text: string, header: boolean, colSpan?: number): TableInsertNode {
  const node: TableInsertNode = {
    type: header ? "tableHeader" : "tableCell",
    content: [cellParagraph(text)],
  };
  if (colSpan && colSpan > 1) node.attrs = { colspan: colSpan };
  return node;
}

/** Parse a `colspan="N"` attribute off an HTML cell's opening tag. Defaults to
 * 1 (and clamps junk to 1). rowspan is intentionally not honored — the table
 * model downstream only supports horizontal spans. */
function parseColspan(attrs: string): number {
  const match = /\bcolspan\s*=\s*["']?(\d+)/i.exec(attrs);
  const n = match ? parseInt(match[1], 10) : 1;
  return Number.isFinite(n) && n > 1 ? n : 1;
}

interface SpanCell {
  text: string;
  colspan: number;
}

/** Build a table row from cells that carry explicit colspans, padding any
 * remaining columns with single empty cells. A lone header cell with no
 * explicit span still spans the whole row (the old banner convenience). */
function spannedTableRow(cells: SpanCell[], width: number, header: boolean): TableInsertNode {
  if (cells.length === 1 && width > 1 && header && cells[0].colspan === 1) {
    return { type: "tableRow", content: [tableCell(cells[0].text, true, width)] };
  }
  const used = cells.reduce((sum, cell) => sum + cell.colspan, 0);
  const content = cells.map((cell) => tableCell(cell.text, header, cell.colspan));
  for (let col = used; col < width; col++) content.push(tableCell("", header));
  return { type: "tableRow", content };
}

function tableRow(cells: string[], width: number, header: boolean): TableInsertNode {
  if (cells.length === 1 && width > 1 && header) {
    return {
      type: "tableRow",
      content: [tableCell(cells[0], true, width)],
    };
  }
  const padded = [...cells, ...Array.from({ length: Math.max(0, width - cells.length) }, () => "")];
  return {
    type: "tableRow",
    content: padded.slice(0, width).map((cell) => tableCell(cell, header)),
  };
}

function decodeHtml(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/gi, "&");
}

function htmlToCell(text: string): string {
  return cleanCell(
    decodeHtml(
      text
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<(?!\/?(?:sup|sub)\b)[^>]+>/gi, " "),
    ),
  );
}

function htmlSideText(text: string): string[] {
  return decodeHtml(text)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h[1-6]|li|caption)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .map(cleanCell)
    .filter(Boolean);
}

function parseHtmlTableText(text: string, options: ParseTableOptions): ParsedTable | null {
  const match = /<table\b[\s\S]*?<\/table>/i.exec(text);
  if (!match) return null;
  const tableHtml = match[0];
  const rows: { cells: SpanCell[]; header: boolean }[] = [];
  for (const rowMatch of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = rowMatch[1];
    const cells: SpanCell[] = [];
    let header = false;
    for (const cellMatch of rowHtml.matchAll(/<(t[hd])\b([^>]*)>([\s\S]*?)<\/t[hd]>/gi)) {
      if (cellMatch[1].toLowerCase() === "th") header = true;
      cells.push({ text: htmlToCell(cellMatch[3]), colspan: parseColspan(cellMatch[2]) });
    }
    if (cells.some((cell) => cell.text !== "")) rows.push({ cells, header });
  }
  if (rows.length === 0) return null;
  // Width counts colspans, so a spanning super-header sets the table width.
  const width = Math.max(...rows.map((row) => row.cells.reduce((sum, c) => sum + c.colspan, 0)));
  if (width < 2) return null;
  const hasHeaderCells = rows.some((row) => row.header);
  const headerRows = options.firstRowHeader === false ? 0 : 1;
  const table: TableInsertNode = {
    type: "table",
    content: rows.map((row, index) =>
      spannedTableRow(row.cells, width, hasHeaderCells ? row.header : index < headerRows),
    ),
  };
  const before = htmlSideText(text.slice(0, match.index));
  const after = htmlSideText(text.slice(match.index + tableHtml.length));
  return {
    content: [...before.map(paragraph), table, ...after.map(paragraph)],
    rows: rows.length,
    cols: width,
  };
}

function isCompactValue(token: string): boolean {
  return (
    /^[+\-–—]?\d+(?:st|nd|rd|th)?$/i.test(token) ||
    /^[+\-–—]?\d+(?:\/[+\-–—]?\d+)+$/i.test(token) ||
    /^[+\-–—]?\d+(?:[+\-–—/]\d+)*$/i.test(token) ||
    /^[+\-–—]$/.test(token)
  );
}

function looksLikeDataRow(tokens: string[]): boolean {
  if (tokens.length < 2) return false;
  const compactValues = tokens.slice(1).filter(isCompactValue).length;
  return compactValues >= Math.max(1, Math.ceil((tokens.length - 1) * 0.6));
}

function modeWidth(rows: string[][]): number {
  const counts = new Map<number, number>();
  for (const row of rows) {
    if (row.length < 2) continue;
    counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
  }
  let bestWidth = 0;
  let bestCount = 0;
  for (const [width, count] of counts) {
    if (count > bestCount || (count === bestCount && width > bestWidth)) {
      bestWidth = width;
      bestCount = count;
    }
  }
  return bestWidth;
}

function normalizeWhitespaceRows(rows: string[][]): string[][] | null {
  const dataRows = rows.filter(looksLikeDataRow);
  if (dataRows.length === 0) return null;
  const width = modeWidth(dataRows) || modeWidth(rows);
  if (width < 2) return null;
  const firstDataIndex = rows.findIndex(looksLikeDataRow);
  return rows.map((row, index) => {
    if (row.length === width) return row;
    if (index < firstDataIndex && row.length === width - 1) return ["", ...row];
    if (row.length < width) return [...row, ...Array.from({ length: width - row.length }, () => "")];
    return [...row.slice(0, width - 1), row.slice(width - 1).join(" ")];
  });
}

function fragmentsFromRows(rows: string[][], firstRowHeader: boolean): Fragment[] {
  const firstDataIndex = rows.findIndex(looksLikeDataRow);
  const headerRows = firstRowHeader ? Math.max(1, firstDataIndex) : 0;
  const frags: Fragment[] = [];
  rows.forEach((row, rowIndex) => {
    const bold = rowIndex < headerRows;
    row.forEach((cell, colIndex) => {
      const text = cleanCell(cell);
      if (!text) return;
      frags.push({
        text,
        font: bold ? PASTED_BOLD_FONT : PASTED_FONT,
        size: PASTED_TEXT_SIZE,
        x: colIndex * PASTED_CELL_WIDTH,
        y: rowIndex * PASTED_ROW_HEIGHT,
        width: Math.max(8, text.length * 4.5),
        height: PASTED_TEXT_SIZE,
      });
    });
  });
  return frags;
}

function tableSize(content: TableInsertNode[]): { rows: number; cols: number } {
  const table = content.find((node) => node.type === "table") as TableInsertNode | undefined;
  const rows = Array.isArray(table?.content) ? (table.content as TableInsertNode[]) : [];
  const cols = rows.reduce((max, row) => {
    const cells = Array.isArray(row.content) ? (row.content as TableInsertNode[]) : [];
    const span = cells.reduce((sum, cell) => {
      const attrs = cell.attrs as { colspan?: number } | undefined;
      return sum + (attrs?.colspan ?? 1);
    }, 0);
    return Math.max(max, span);
  }, 0);
  return { rows: rows.length, cols };
}

function parseSingleSpaceTable(
  tableLines: string[],
  options: ParseTableOptions,
): ParsedTable | null {
  const tokenRows = tableLines
    .map((line) => line.trim().split(/\s+/).map(cleanCell).filter(Boolean))
    .filter((row) => row.length > 0);
  const rows = normalizeWhitespaceRows(tokenRows);
  if (!rows) return null;
  const frags = fragmentsFromRows(rows, options.firstRowHeader !== false);
  if (frags.length === 0) return null;
  const profile: FontProfile = {
    bodyFont: PASTED_FONT,
    bodySize: PASTED_TEXT_SIZE,
    headingSizes: [],
    tableFonts: [PASTED_FONT, PASTED_BOLD_FONT],
  };
  const { tables } = extractTables(assembleLines(frags), profile);
  if (tables.length === 0) return null;
  const doc = toTipTap([tables[0]]);
  const content = (doc.content ?? []) as TableInsertNode[];
  const { rows: rowCount, cols } = tableSize(content);
  if (rowCount === 0 || cols < 2) return null;
  return { content, rows: rowCount, cols };
}

function isLevelValue(text: string): boolean {
  return /^\d+(?:st|nd|rd|th)$/i.test(cleanCell(text));
}

function looseWords(line: string): string[] {
  return cleanCell(line).split(/\s+/).filter(Boolean);
}

function parseLeadingCompactSuffixRow(line: string): string[] | null {
  const tokens = looseWords(line);
  if (tokens.length < 2) return null;
  for (let suffixStart = 1; suffixStart < tokens.length; suffixStart++) {
    const values = tokens.slice(suffixStart);
    if (values.every(isCompactValue)) {
      const rowKey = tokens.slice(0, suffixStart).join(" ");
      if (!rowKey) return null;
      return [rowKey, ...values];
    }
  }
  return null;
}

function compactRow(line: string): string[] | null {
  const cells = looseWords(line);
  if (cells.length === 0 || !cells.every(isCompactValue)) return null;
  return cells;
}

function splitHeaderIntoColumns(line: string, width: number): string[] | null {
  const cells = splitRow(line);
  if (cells.length === width) return cells;
  const words = looseWords(line);
  if (words.length === width) return words;
  return null;
}

function distributedHeaders(words: string[], width: number): string[] {
  return Array.from({ length: width }, (_, index) => {
    const start = Math.floor((index * words.length) / width);
    const end = Math.floor(((index + 1) * words.length) / width);
    return words.slice(start, Math.max(start + 1, end)).join(" ");
  });
}

function deriveBlockHeaders(headerLines: string[], width: number, keyedFirstBlock = false): string[] {
  const cleanHeaders = headerLines.map(cleanCell).filter(Boolean);
  if (width <= 0) return [];
  if (width === 1) return [cleanHeaders.join(" ") || "Column 1"];

  const columnRows = cleanHeaders.map((line) => splitHeaderIntoColumns(line, width));
  if (columnRows.every(Boolean)) {
    return Array.from({ length: width }, (_, columnIndex) =>
      columnRows
        .map((row) => row?.[columnIndex] ?? "")
        .filter(Boolean)
        .join(" "),
    );
  }

  if (keyedFirstBlock && width === 2 && cleanHeaders.length > 0) {
    const lastHeader = cleanHeaders[cleanHeaders.length - 1];
    const words = looseWords(lastHeader);
    if (words.length >= 2) {
      const keyHeader = words[0];
      const valueHeader = [
        ...cleanHeaders.slice(0, -1),
        words.slice(1).join(" "),
      ].filter(Boolean).join(" ");
      return [keyHeader, valueHeader || "Column 2"];
    }
  }

  const words = looseWords(cleanHeaders.join(" "));
  const headers = words.length >= width
    ? distributedHeaders(words, width)
    : [...cleanHeaders, ...Array.from({ length: width - cleanHeaders.length }, () => "")];
  return headers.slice(0, width).map((header, index) => header || `Column ${index + 1}`);
}

function parseFirstKeyedBlock(lines: string[]):
  | { headers: string[]; rows: string[][]; nextIndex: number }
  | null {
  const maxHeaderLines = Math.min(5, lines.length - 3);
  let best: { headers: string[]; rows: string[][]; nextIndex: number; score: number } | null = null;

  for (let dataStart = 1; dataStart <= maxHeaderLines; dataStart++) {
    const headerLines = lines.slice(0, dataStart);
    if (!headerLines.every(isLikelyHeaderCell)) continue;

    const firstRow = parseLeadingCompactSuffixRow(lines[dataStart]);
    if (!firstRow) continue;

    const width = firstRow.length;
    const rows = [firstRow];
    let pos = dataStart + 1;
    while (pos < lines.length) {
      const row = parseLeadingCompactSuffixRow(lines[pos]);
      if (!row || row.length !== width) break;
      rows.push(row);
      pos++;
    }

    if (rows.length < 3) continue;
    const headers = deriveBlockHeaders(headerLines, width, true);
    const score = rows.length * 10 + width - dataStart;
    if (!best || score > best.score) {
      best = { headers, rows, nextIndex: pos, score };
    }
  }

  return best ? { headers: best.headers, rows: best.rows, nextIndex: best.nextIndex } : null;
}

function parseCompactColumnBlock(
  lines: string[],
  pos: number,
  rowCount: number,
): { headers: string[]; rows: string[][]; nextIndex: number } | null {
  const remaining = lines.length - pos;
  const maxHeaderLines = Math.min(4, remaining - rowCount);
  for (let headerLength = 1; headerLength <= maxHeaderLines; headerLength++) {
    const headerLines = lines.slice(pos, pos + headerLength);
    if (!headerLines.every(isLikelyHeaderCell)) continue;

    const rows = lines
      .slice(pos + headerLength, pos + headerLength + rowCount)
      .map(compactRow);
    if (rows.some((row) => !row)) continue;

    const compactRows = rows as string[][];
    const width = compactRows[0]?.length ?? 0;
    if (width < 1 || !compactRows.every((row) => row.length === width)) continue;

    return {
      headers: deriveBlockHeaders(headerLines, width),
      rows: compactRows,
      nextIndex: pos + headerLength + rowCount,
    };
  }
  return null;
}

function parseTextColumnBlock(
  lines: string[],
  pos: number,
  rowCount: number,
): { headers: string[]; rows: string[][]; nextIndex: number } | null {
  const remaining = lines.length - pos;
  const maxHeaderLines = Math.min(4, remaining - rowCount);
  for (let headerLength = 1; headerLength <= maxHeaderLines; headerLength++) {
    const headerLines = lines.slice(pos, pos + headerLength);
    if (!headerLines.every(isLikelyHeaderCell)) continue;

    const data = lines.slice(pos + headerLength, pos + headerLength + rowCount);
    if (data.length !== rowCount || data.some((line) => line === "")) continue;
    return {
      headers: [headerLines.join(" ")],
      rows: data.map((line) => [line]),
      nextIndex: pos + headerLength + rowCount,
    };
  }
  return null;
}

function parsePdfColumnBlockTable(
  tableLines: string[],
  options: ParseTableOptions,
): ParsedTable | null {
  const lines = tableLines.map(cleanCell).filter(Boolean);
  if (lines.length < 8) return null;

  const firstBlock = parseFirstKeyedBlock(lines);
  if (!firstBlock) return null;

  const rowCount = firstBlock.rows.length;
  const compactBlocks: Array<{ headers: string[]; rows: string[][] }> = [];
  const textBlocks: Array<{ headers: string[]; rows: string[][] }> = [];
  let pos = firstBlock.nextIndex;
  let parsedBlocks = 0;
  let trailingParagraphs: TableInsertNode[] = [];

  while (pos < lines.length) {
    const compactBlock = parseCompactColumnBlock(lines, pos, rowCount);
    const textBlock = compactBlock ? null : parseTextColumnBlock(lines, pos, rowCount);
    if (!compactBlock && !textBlock) {
      trailingParagraphs = lines.slice(pos).map(paragraph);
      break;
    }

    const block = compactBlock ?? textBlock;
    if (!block) return null;
    if (compactBlock) compactBlocks.push({ headers: block.headers, rows: block.rows });
    else textBlocks.push({ headers: block.headers, rows: block.rows });
    pos = block.nextIndex;
    parsedBlocks++;
  }

  if (parsedBlocks === 0) return null;

  const orderedBlocks = [
    { headers: firstBlock.headers, rows: firstBlock.rows },
    ...compactBlocks,
    ...textBlocks,
  ];
  const headers = orderedBlocks.flatMap((block) => block.headers);
  if (headers.length < 2) return null;
  const bodyRows = firstBlock.rows.map((_, rowIndex) =>
    orderedBlocks.flatMap((block) => block.rows[rowIndex] ?? []),
  );
  const rows = [headers, ...bodyRows];
  const headerRows = options.firstRowHeader === false ? 0 : 1;
  const table: TableInsertNode = {
    type: "table",
    content: rows.map((row, index) => tableRow(row, headers.length, index < headerRows)),
  };
  return {
    content: [table, ...trailingParagraphs],
    rows: rows.length,
    cols: headers.length,
  };
}

function parseStackedLevelTable(
  tableLines: string[],
  options: ParseTableOptions,
): ParsedTable | null {
  const lines = tableLines.map(cleanCell).filter(Boolean);
  const levelIndex = lines.findIndex((line) => /^level$/i.test(line));
  if (levelIndex < 0) return null;

  const levels: string[] = [];
  let pos = levelIndex + 1;
  while (pos < lines.length && isLevelValue(lines[pos])) {
    levels.push(lines[pos]);
    pos++;
  }
  if (levels.length < 3) return null;

  const dataRows = levels.length;
  const columns: { header: string[]; data: string[] }[] = [
    { header: [lines[levelIndex]], data: levels },
  ];

  while (pos < lines.length) {
    const remaining = lines.length - pos;
    if (remaining <= dataRows) return null;

    let numericStart = -1;
    const maxHeaderLines = Math.min(4, remaining - dataRows);
    for (let offset = 1; offset <= maxHeaderLines; offset++) {
      const sample = lines.slice(pos + offset, pos + offset + dataRows);
      if (sample.length !== dataRows) continue;
      if (!isCompactValue(sample[0])) continue;
      const compactRatio = sample.filter(isCompactValue).length / sample.length;
      if (compactRatio >= 0.85) {
        numericStart = pos + offset;
        break;
      }
    }

    if (numericStart >= 0) {
      const header = lines.slice(pos, numericStart);
      if (header.length === 0 || header.length > 4 || !header.every(isLikelyHeaderCell)) {
        return null;
      }
      columns.push({ header, data: lines.slice(numericStart, numericStart + dataRows) });
      pos = numericStart + dataRows;
      continue;
    }

    const headerLength = remaining - dataRows;
    if (headerLength < 1 || headerLength > 4) return null;
    const header = lines.slice(pos, pos + headerLength);
    if (!header.every(isLikelyHeaderCell)) return null;
    columns.push({ header, data: lines.slice(pos + headerLength) });
    pos = lines.length;
  }

  const numericColumns = columns
    .slice(1)
    .filter((column) => column.data.filter(isCompactValue).length / column.data.length >= 0.85);
  if (columns.length < 3 || numericColumns.length < 2) return null;

  const rows = [
    columns.map((column) => column.header.join(" ")),
    ...Array.from({ length: dataRows }, (_, rowIndex) =>
      columns.map((column) => column.data[rowIndex] ?? ""),
    ),
  ];
  const headerRows = options.firstRowHeader === false ? 0 : 1;
  const table: TableInsertNode = {
    type: "table",
    content: rows.map((row, index) => tableRow(row, columns.length, index < headerRows)),
  };
  return {
    content: [table],
    rows: rows.length,
    cols: columns.length,
  };
}

function isDieCode(text: string): boolean {
  return /^d\d+$/i.test(cleanCell(text));
}

function isLikelyHeaderCell(text: string): boolean {
  const cell = cleanCell(text);
  if (!cell || cell.length > 60) return false;
  if (/[.!?]$/.test(cell)) return false;
  if (isCompactValue(cell) || isDieCode(cell)) return false;
  if (!/[A-Za-z]/.test(cell)) return false;
  return cell.split(/\s+/).length <= 6;
}

function isLikelyColumnKeyCell(text: string): boolean {
  const cell = cleanCell(text);
  if (!cell) return false;
  if (isCompactValue(cell) || isDieCode(cell)) return true;
  if (/^\d+\s*(?:ft\.?|feet)$/i.test(cell)) return true;
  if (/[.!?]$/.test(cell)) return false;
  return cell.length <= 16 && cell.split(/\s+/).length <= 3 && !cell.includes(",");
}

function parseColumnMajorTable(
  tableLines: string[],
  options: ParseTableOptions,
): ParsedTable | null {
  const lines = tableLines.map(cleanCell).filter(Boolean);
  if (lines.length < 6) return null;

  let best: { rows: string[][]; score: number } | null = null;
  const maxCols = Math.min(6, Math.floor(lines.length / 3));
  const headerRows = options.firstRowHeader === false ? 0 : 1;

  for (let cols = 2; cols <= maxCols; cols++) {
    if (lines.length % cols !== 0) continue;
    const rowsPerColumn = lines.length / cols;
    if (rowsPerColumn < 3) continue;

    const columns = Array.from({ length: cols }, (_, colIndex) =>
      lines.slice(colIndex * rowsPerColumn, (colIndex + 1) * rowsPerColumn),
    );
    if (headerRows > 0 && !columns.every((column) => isLikelyHeaderCell(column[0]))) {
      continue;
    }

    const firstColumnData = columns[0].slice(headerRows);
    if (firstColumnData.length < 2) continue;
    const keyRatio =
      firstColumnData.filter(isLikelyColumnKeyCell).length / firstColumnData.length;
    if (keyRatio < 0.6) continue;

    const nonEmptyColumns = columns
      .map((column) => column.slice(headerRows))
      .filter((column) => column.some((cell) => cell !== "")).length;
    if (nonEmptyColumns < 2) continue;

    const rows = Array.from({ length: rowsPerColumn }, (_, rowIndex) =>
      columns.map((column) => column[rowIndex] ?? ""),
    );
    const headerScore = headerRows > 0
      ? columns.filter((column) => isLikelyHeaderCell(column[0])).length
      : 0;
    const shortKeyRatio =
      firstColumnData.filter((cell) => cell.length <= 16).length / firstColumnData.length;
    const score = headerScore * 10 + keyRatio * 5 + shortKeyRatio * 3 + rowsPerColumn / 10;
    if (!best || score > best.score) best = { rows, score };
  }

  if (!best) return null;
  const cols = Math.max(...best.rows.map((row) => row.length));
  const table: TableInsertNode = {
    type: "table",
    content: best.rows.map((row, index) => tableRow(row, cols, index < headerRows)),
  };
  return {
    content: [table],
    rows: best.rows.length,
    cols,
  };
}

export function parseTableText(text: string, options: ParseTableOptions = {}): ParsedTable | null {
  const htmlParsed = parseHtmlTableText(text, options);
  if (htmlParsed) return htmlParsed;

  const rawLines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !isBorderLine(line));
  if (rawLines.length === 0) return null;

  let caption: string | null = null;
  const tableLines = [...rawLines];
  if (tableLines.length > 1 && isCaptionLine(tableLines[0])) {
    caption = tableLines.shift() ?? null;
  }

  const columnBlockTable = parsePdfColumnBlockTable(tableLines, options);
  if (columnBlockTable) {
    return {
      ...columnBlockTable,
      content: caption ? [paragraph(caption), ...columnBlockTable.content] : columnBlockTable.content,
    };
  }

  const delimitedLines = mergeWrappedDelimitedLines(tableLines);
  const splitRows = delimitedLines
    .map((line) => ({ line, cells: splitRow(line) }))
    .filter((row) => row.cells.some((cell) => cell !== ""));
  const rows = splitRows.map((row) => row.cells);
  if (rows.length === 0) return null;
  const width = Math.max(...rows.map((row) => row.length));
  if (width < 2) {
    const parsed = parseSingleSpaceTable(tableLines, options);
    const fallback =
      parsed ??
      parseStackedLevelTable(tableLines, options) ??
      parseColumnMajorTable(tableLines, options);
    if (!fallback) return null;
    return {
      ...fallback,
      content: caption ? [paragraph(caption), ...fallback.content] : fallback.content,
    };
  }

  const firstTableRow = splitRows.findIndex((row) => row.cells.length >= 2);
  let lastTableRow = -1;
  for (let index = splitRows.length - 1; index >= 0; index--) {
    if (splitRows[index].cells.length >= 2) {
      lastTableRow = index;
      break;
    }
  }
  if (firstTableRow < 0 || lastTableRow < firstTableRow) return null;
  const leadingParagraphs = [
    ...(caption ? [caption] : []),
    ...splitRows.slice(0, firstTableRow).map((row) => row.cells.join(" ")),
  ];
  const trailingParagraphs = splitRows.slice(lastTableRow + 1).map((row) => row.cells.join(" "));
  const tableRows = splitRows.slice(firstTableRow, lastTableRow + 1).map((row) => row.cells);
  const tableWidth = Math.max(...tableRows.map((row) => row.length));
  const headerRows = options.firstRowHeader === false ? 0 : 1;
  const table: TableInsertNode = {
    type: "table",
    content: tableRows.map((row, index) => tableRow(row, tableWidth, index < headerRows)),
  };

  return {
    content: [...leadingParagraphs.map(paragraph), table, ...trailingParagraphs.map(paragraph)],
    rows: tableRows.length,
    cols: tableWidth,
  };
}
