// Word (.docx) export: a pure recursive walker over TipTap document JSON
// producing a `docx` (v9) Document. Mirrors the markdown walker's
// defensiveness — unknown nodes salvage their inline text, unknown marks
// pass text through unstyled, and anything in `attrs` is tolerated.
//
// docx v9 API notes (verified against node_modules/docx/dist/index.d.ts):
//   - run properties are `bold`, `italics`, `superScript`, `subScript`
//     (note the casing — camelCase with capital S);
//   - `Paragraph({ bullet: { level } })` uses docx's built-in bullet
//     numbering; ordered lists need an explicit Document-level
//     `numbering.config` entry per reference;
//   - `Packer.toBuffer` works in node, `Packer.toBlob` in the webview.

import {
  AlignmentType,
  Document,
  HeadingLevel,
  LevelFormat,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import type { ILevelsOptions, IRunOptions } from "docx";
import type { DocNode } from "./markdown";

/** Light gray header-cell fill — theme-independent, like the HTML export. */
const HEADER_FILL = "D9D9D9";
const READ_ALOUD_FILL = "E4E6F1";

/** Indent per list level, twips (720 = 0.5"). */
const LIST_INDENT = 720;
const INDENTED_LABEL_LEFT = 360;

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

/** Level definitions shared by every ordered-list reference: decimal
 * markers ("1.", "2." …) at increasing indents, 9 levels deep (the OOXML
 * maximum). Word renders the marker from `text` = "%N." per level. */
const ORDERED_LEVELS: readonly ILevelsOptions[] = Array.from(
  { length: 9 },
  (_, level) => ({
    level,
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    alignment: AlignmentType.START,
    style: {
      paragraph: {
        indent: { left: LIST_INDENT * (level + 1), hanging: 360 },
      },
    },
  }),
);

/**
 * Map one TipTap text node to docx TextRun options. Exported for tests —
 * this is where the v9 option-name mapping (italic → italics,
 * superscript → superScript, …) lives. Unknown marks are ignored; the
 * text always survives.
 */
export function textRunOptions(node: DocNode): IRunOptions {
  const opts: {
    text: string;
    bold?: boolean;
    italics?: boolean;
    superScript?: boolean;
    subScript?: boolean;
  } = { text: node.text ?? "" };
  for (const mark of node.marks ?? []) {
    switch (mark.type) {
      case "bold":
        opts.bold = true;
        break;
      case "italic":
        opts.italics = true;
        break;
      case "superscript":
        opts.superScript = true;
        break;
      case "subscript":
        opts.subScript = true;
        break;
      default:
        break; // unknown mark: keep the text, drop the styling
    }
  }
  return opts;
}

/** Build the runs for an inline sequence (text + hardBreak). `forceBold`
 * is used by table header cells. Unknown inline wrappers are unwrapped. */
function inlineRuns(content: DocNode[] | undefined, forceBold = false): TextRun[] {
  const runs: TextRun[] = [];
  for (const node of content ?? []) {
    if (node.type === "text") {
      const opts = textRunOptions(node);
      runs.push(new TextRun(forceBold ? { ...opts, bold: true } : opts));
    } else if (node.type === "hardBreak") {
      runs.push(new TextRun({ text: "", break: 1 }));
    } else {
      runs.push(...inlineRuns(node.content, forceBold));
    }
  }
  return runs;
}

/** Walk context: ordered lists allocate one numbering reference PER LIST
 * INSTANCE so each list restarts at 1 (a single shared reference would
 * continue numbering across separate lists — not what users expect). */
interface BuildCtx {
  orderedRefs: { reference: string; start: number }[];
}

/** Starting number of an ordered list (preserved from the source, e.g. a
 * second column that begins at 30); defaults to 1. */
function listStart(node: DocNode): number {
  const s = node.attrs?.start;
  return typeof s === "number" && s >= 1 ? s : 1;
}

function newOrderedRef(ctx: BuildCtx, start = 1): string {
  const ref = `ordered-${ctx.orderedRefs.length}`;
  ctx.orderedRefs.push({ reference: ref, start });
  return ref;
}

/** The list marker for the current list: docx built-in bullets, or one of
 * our per-instance ordered references. */
type ListMarker = { kind: "bullet" } | { kind: "ordered"; reference: string };

/** Flatten a (possibly nested) list to a Paragraph sequence. The first
 * paragraph-like child of each item carries the marker; continuation
 * paragraphs are indented to align under the item text. */
function listParagraphs(
  list: DocNode,
  marker: ListMarker,
  level: number,
  ctx: BuildCtx,
): Paragraph[] {
  // OOXML defines list levels 0-8 only; docx throws above 9 and level 9
  // itself has no defined marker formatting. Deeper nesting flattens to 8.
  const lvl = Math.min(level, 8);
  const out: Paragraph[] = [];
  for (const item of list.content ?? []) {
    let firstDone = false;
    for (const child of item.content ?? []) {
      if (child.type === "bulletList") {
        out.push(...listParagraphs(child, { kind: "bullet" }, lvl + 1, ctx));
      } else if (child.type === "orderedList") {
        const reference = newOrderedRef(ctx, listStart(child));
        out.push(
          ...listParagraphs(child, { kind: "ordered", reference }, lvl + 1, ctx),
        );
      } else {
        const children = inlineRuns(child.content);
        if (!firstDone) {
          out.push(
            new Paragraph(
              marker.kind === "bullet"
                ? { children, bullet: { level: lvl } }
                : { children, numbering: { reference: marker.reference, level: lvl } },
            ),
          );
          firstDone = true;
        } else {
          // Continuation paragraph: no second marker, just the indent.
          out.push(
            new Paragraph({
              children,
              indent: { left: LIST_INDENT * (lvl + 1) },
            }),
          );
        }
      }
    }
  }
  return out;
}

/** One table cell. Header cells get bold runs and a light gray fill so the
 * styling survives in any Word theme. An empty cell still needs one
 * (empty) paragraph — OOXML requires `<w:p>` in every `<w:tc>`. */
function buildCell(cell: DocNode, header: boolean): TableCell {
  const paragraphs = (cell.content ?? []).map(
    (child) => new Paragraph({ children: inlineRuns(child.content, header) }),
  );
  const colspan = Number((cell.attrs as { colspan?: number } | undefined)?.colspan) || 1;
  return new TableCell({
    children: paragraphs.length > 0 ? paragraphs : [new Paragraph({})],
    ...(colspan > 1 ? { columnSpan: colspan } : {}),
    ...(header
      ? {
          shading: {
            type: ShadingType.CLEAR,
            color: "auto",
            fill: HEADER_FILL,
          },
        }
      : {}),
  });
}

function buildTable(node: DocNode): Table | null {
  const rows = (node.content ?? [])
    .filter((row) => (row.content ?? []).length > 0)
    .map(
      (row) =>
        new TableRow({
          children: (row.content ?? []).map((cell) =>
            buildCell(cell, cell.type === "tableHeader"),
          ),
        }),
    );
  if (rows.length === 0) return null;
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows,
  });
}

/** Render one block node to zero or more docx file children. */
function blockChildren(node: DocNode, ctx: BuildCtx): (Paragraph | Table)[] {
  switch (node.type) {
    case "heading": {
      const levelAttr = node.attrs?.level;
      const level =
        typeof levelAttr === "number" && levelAttr >= 1 && levelAttr <= HEADINGS.length
          ? levelAttr
          : 1;
      return [
        new Paragraph({ heading: HEADINGS[level - 1], children: inlineRuns(node.content) }),
      ];
    }
    case "paragraph": {
      const children = inlineRuns(node.content);
      return children.length > 0
        ? [
            new Paragraph({
              children,
              ...(node.attrs?.paragraphStyle === "indented-label"
                ? { indent: { left: INDENTED_LABEL_LEFT } }
                : {}),
            }),
          ]
        : [];
    }
    case "bulletList":
      return listParagraphs(node, { kind: "bullet" }, 0, ctx);
    case "orderedList":
      return listParagraphs(node, { kind: "ordered", reference: newOrderedRef(ctx, listStart(node)) }, 0, ctx);
    case "table": {
      const table = buildTable(node);
      return table ? [table] : [];
    }
    case "blockquote":
      // Salvage the inner blocks as-is (no quote decoration — content first).
      return (node.content ?? []).flatMap((child) => blockChildren(child, ctx));
    case "sidebar": {
      const inner = (node.content ?? []).flatMap((child) => blockChildren(child, ctx));
      if (inner.length === 0) return [];
      return [
        new Paragraph({ thematicBreak: true }),
        ...inner,
        new Paragraph({ thematicBreak: true }),
      ];
    }
    case "readAloud": {
      const out: (Paragraph | Table)[] = [];
      for (const child of node.content ?? []) {
        if (child.type === "paragraph" || child.type === "heading") {
          out.push(
            new Paragraph({
              children: inlineRuns(child.content),
              shading: { type: ShadingType.CLEAR, color: "auto", fill: READ_ALOUD_FILL },
            }),
          );
        } else {
          out.push(...blockChildren(child, ctx));
        }
      }
      return out;
    }
    case "codeBlock": {
      const runs = (node.content ?? [])
        .filter((n) => n.type === "text")
        .map((n) => new TextRun({ text: n.text ?? "", font: "Consolas" }));
      return runs.length > 0 ? [new Paragraph({ children: runs })] : [];
    }
    case "horizontalRule":
      return [new Paragraph({ thematicBreak: true })];
    default: {
      // Unknown block: salvage its inline text rather than dropping content.
      const children = inlineRuns(node.content);
      return children.length > 0 ? [new Paragraph({ children })] : [];
    }
  }
}

/** Build the document body. Exported (as docxChildren) so tests can assert
 * on the constructed Paragraph/Table tree before packing. */
function buildBody(doc: DocNode): { children: (Paragraph | Table)[]; ctx: BuildCtx } {
  const ctx: BuildCtx = { orderedRefs: [] };
  const children = (doc.content ?? []).flatMap((node) => blockChildren(node, ctx));
  return { children, ctx };
}

/** The docx file children for a TipTap doc — the testable core of toDocx. */
export function docxChildren(doc: DocNode): (Paragraph | Table)[] {
  return buildBody(doc).children;
}

/**
 * Convert a TipTap document (editor.getJSON()) to a docx Document.
 * Pack with `Packer.toBlob` (webview) or `Packer.toBuffer` (node).
 * An empty doc yields a valid Document with an empty body.
 */
export function toDocx(doc: DocNode): Document {
  const { children, ctx } = buildBody(doc);
  return new Document({
    ...(ctx.orderedRefs.length > 0
      ? {
          numbering: {
            config: ctx.orderedRefs.map(({ reference, start }) => ({
              reference,
              // Override level 0's start so a list that begins at >1 keeps its
              // numbering (e.g. a second column 30–55).
              levels:
                start > 1
                  ? ORDERED_LEVELS.map((lvl) => (lvl.level === 0 ? { ...lvl, start } : lvl))
                  : ORDERED_LEVELS,
            })),
          },
        }
      : {}),
    sections: [{ children }],
  });
}
