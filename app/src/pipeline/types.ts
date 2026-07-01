/** One positioned text run from the PDF. y is TOP-DOWN (0 = page top). */
export interface Fragment {
  text: string;
  font: string;   // PostScript name, subset prefix stripped, e.g. "00CelestiaAntiqua-Semibold"
  size: number;
  x: number;
  y: number;      // baseline, top-down
  width: number;
  height: number;
}

export interface StyledSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  sup?: boolean;
  sub?: boolean;
}

export interface ParagraphAttrs {
  paragraphStyle?: "indented-label";
}

export interface Line {
  frags: Fragment[];
  x: number;       // left edge
  y: number;       // baseline
  width: number;
}

/** One table cell. colSpan > 1 merges this cell across columns (e.g. a
 * "Can't cast spells…" row that stretches the full width of a sub-table). */
export interface TableCell {
  spans: StyledSpan[];
  colSpan?: number;
}

export type Block =
  | { type: "paragraph"; spans: StyledSpan[]; attrs?: ParagraphAttrs }
  | { type: "heading"; level: 1 | 2 | 3 | 4; spans: StyledSpan[] }
  | { type: "bulletList" | "orderedList"; items: StyledSpan[][]; start?: number }
  | {
      type: "table";
      caption?: StyledSpan[];
      header?: TableCell[];
      headerRows?: TableCell[][];
      rows: TableCell[][];
    };

export interface FontProfile {
  bodyFont: string;
  bodySize: number;
  /** display/heading font sizes sorted desc → heading levels 1..4 */
  headingSizes: { font: string; size: number; level: 1 | 2 | 3 | 4 }[];
  tableFonts: string[]; // fonts used predominantly in grid-aligned regions (e.g. ScalaSans*)
}
