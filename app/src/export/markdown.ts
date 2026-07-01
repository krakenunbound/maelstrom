// Markdown export: a pure recursive walker over TipTap document JSON
// (editor.getJSON()). No TipTap imports — the doc shape is plain data, and
// keeping this dependency-free makes it trivially unit-testable in node.
//
// Output dialect is GitHub-flavored markdown: pipe tables, `-` bullets,
// `1.` ordered items, and raw <sup>/<sub> tags for the two marks markdown
// has no native syntax for.

/** Loose TipTap JSON node. getJSON() decorates nodes with default attrs
 * (colspan, rowspan, …) — the walker must tolerate anything in `attrs`. */
export interface DocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: DocNode[];
}

/** Wrap `core` in the delimiter for one mark. Unknown mark types pass the
 * text through unchanged (forward-compat with schema additions). */
function applyMark(core: string, type: string): string {
  switch (type) {
    case "bold":
      return `**${core}**`;
    case "italic":
      return `*${core}*`;
    case "superscript":
      return `<sup>${core}</sup>`;
    case "subscript":
      return `<sub>${core}</sub>`;
    default:
      return core;
  }
}

/**
 * Render one text node, applying its marks. BOUNDARY RULE: markdown emphasis
 * delimiters are only recognized when flush against non-space text, so any
 * leading/trailing whitespace in the node stays OUTSIDE the delimiters —
 * {text:"Benefit:", bold} + {text:" +4"} must yield "**Benefit:** +4",
 * and {text:"Benefit: ", bold} + {text:"+4"} the same.
 */
function renderTextNode(node: DocNode): string {
  const text = node.text ?? "";
  const marks = node.marks ?? [];
  if (marks.length === 0 || text.trim() === "") return text;
  const leading = /^\s*/.exec(text)![0];
  const trailing = /\s*$/.exec(text.slice(leading.length))![0];
  let core = text.slice(leading.length, text.length - trailing.length);
  for (const mark of marks) core = applyMark(core, mark.type);
  return leading + core + trailing;
}

function escapeHtmlAttr(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizeImageWidth(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(10, Math.min(100, Math.round(value)));
  }
  if (typeof value !== "string") return null;
  const match = /(\d+(?:\.\d+)?)/.exec(value);
  if (!match) return null;
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(10, Math.min(100, Math.round(parsed)));
}

function renderImage(node: DocNode): string | null {
  const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
  if (!src) return null;
  const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
  const title = typeof node.attrs?.title === "string" ? node.attrs.title : "";
  const width = normalizeImageWidth(node.attrs?.imageWidth);
  if (!width) {
    const titlePart = title ? ` "${title.replace(/"/g, "\\\"")}"` : "";
    return `![${alt.replace(/]/g, "\\]")}](${src}${titlePart})`;
  }
  return `<img src="${escapeHtmlAttr(src)}" alt="${escapeHtmlAttr(alt)}"${title ? ` title="${escapeHtmlAttr(title)}"` : ""} style="width: ${width}%; height: auto;">`;
}

/** Render inline content (text + hardBreak) to a single string. */
function renderInline(content: DocNode[] | undefined): string {
  if (!content) return "";
  return content
    .map((n) => {
      if (n.type === "text") return renderTextNode(n);
      if (n.type === "hardBreak") return "\n";
      // Unknown inline node: render its text content, drop the wrapper.
      return renderInline(n.content);
    })
    .join("");
}

/** Flatten a table cell to one line: paragraphs joined by spaces, pipes
 * escaped so cell text can't break the row out of the table. */
function renderCell(cell: DocNode): string {
  const parts = (cell.content ?? [])
    .map((child) => renderInline(child.content).replace(/\n/g, " ").trim())
    .filter((s) => s !== "");
  return parts.join(" ").replace(/\|/g, "\\|");
}

/** True when every cell of the row is a tableHeader (and there is one). */
function isHeaderRow(row: DocNode): boolean {
  const cells = row.content ?? [];
  return cells.length > 0 && cells.every((c) => c.type === "tableHeader");
}

function renderTable(node: DocNode): string {
  const lines: string[] = [];
  (node.content ?? []).forEach((row, i) => {
    const cells = (row.content ?? []).map(renderCell);
    if (cells.length === 0) return;
    lines.push(`| ${cells.join(" | ")} |`);
    // Pipe tables need the --- separator after the header row. Only the
    // FIRST row can be one; a header-less table gets no separator (the
    // data rows are at least not mislabeled as headers).
    if (i === 0 && isHeaderRow(row)) {
      lines.push(`| ${cells.map(() => "---").join(" | ")} |`);
    }
  });
  return lines.join("\n");
}

/** Render a list to indented lines. `indent` is the number of leading
 * spaces for this nesting level; nested lists indent by the parent item's
 * MARKER WIDTH (CommonMark requires content indented past the marker —
 * 2 cols for "- ", 3 for "1. ", 4 for "10. "). */
function renderList(node: DocNode, ordered: boolean, indent: number): string {
  const pad = " ".repeat(indent);
  const startAttr = node.attrs?.start;
  const start = ordered && typeof startAttr === "number" && startAttr >= 1 ? startAttr : 1;
  const lines: string[] = [];
  (node.content ?? []).forEach((item, i) => {
    const marker = ordered ? `${start + i}. ` : "- ";
    let firstLineDone = false;
    for (const child of item.content ?? []) {
      if (child.type === "bulletList" || child.type === "orderedList") {
        lines.push(renderList(child, child.type === "orderedList", indent + marker.length));
      } else {
        // Paragraph (or anything paragraph-like) inside the item.
        const text = renderInline(child.content).replace(/\n/g, " ");
        if (!firstLineDone) {
          lines.push(pad + marker + text);
          firstLineDone = true;
        } else {
          // Continuation paragraph: align under the item text.
          lines.push(pad + " ".repeat(marker.length) + text);
        }
      }
    }
    if (!firstLineDone && (item.content ?? []).length === 0) {
      lines.push(pad + marker.trimEnd());
    }
  });
  return lines.join("\n");
}

/** Render one top-level (or blockquote-nested) block to a string WITHOUT
 * trailing newline. Returns null for blocks that produce nothing. */
function renderBlock(node: DocNode): string | null {
  switch (node.type) {
    case "heading": {
      const levelAttr = node.attrs?.level;
      const level =
        typeof levelAttr === "number" && levelAttr >= 1 && levelAttr <= 6
          ? levelAttr
          : 1;
      return `${"#".repeat(level)} ${renderInline(node.content)}`;
    }
    case "paragraph": {
      const text = renderInline(node.content);
      if (text === "") return null;
      return node.attrs?.paragraphStyle === "indented-label" ? `  ${text}` : text;
    }
    case "bulletList":
      return renderList(node, false, 0);
    case "orderedList":
      return renderList(node, true, 0);
    case "table":
      return renderTable(node);
    case "image":
      return renderImage(node);
    case "blockquote": {
      const inner = renderBlocks(node.content);
      return inner === "" ? null : inner.split("\n").map((l) => `> ${l}`).join("\n");
    }
    case "sidebar": {
      const inner = renderBlocks(node.content);
      return inner === "" ? null : `---\n\n${inner}\n\n---`;
    }
    case "readAloud": {
      const inner = renderBlocks(node.content);
      return inner === "" ? null : inner.split("\n").map((l) => `> ${l}`).join("\n");
    }
    case "codeBlock":
      return "```\n" + renderInline(node.content) + "\n```";
    case "horizontalRule":
      return "---";
    default: {
      // Unknown block: salvage its inline text rather than dropping content.
      const text = renderInline(node.content);
      return text === "" ? null : text;
    }
  }
}

/** Render a block sequence, blank line between blocks, no trailing newline. */
function renderBlocks(content: DocNode[] | undefined): string {
  return (content ?? [])
    .map(renderBlock)
    .filter((b): b is string => b !== null && b !== "")
    .join("\n\n");
}

/**
 * Serialize a TipTap document (editor.getJSON()) to GitHub-flavored
 * markdown. Blocks are separated by blank lines; non-empty output always
 * ends with a single trailing newline. An empty doc serializes to "".
 */
export function toMarkdown(doc: DocNode): string {
  const body = renderBlocks(doc.content);
  return body === "" ? "" : body + "\n";
}
