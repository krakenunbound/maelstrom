// HTML export: TipTap's own generateHTML renders the document body through
// the editor schema (so it round-trips exactly what the editor shows),
// wrapped in a minimal standalone page with embedded CSS.
//
// generateHTML lives in @tiptap/core in v3 (verified: @tiptap/core 3.26
// dist/index.d.ts exports `generateHTML(doc, extensions)`); we import it via
// @tiptap/react, which re-exports all of core and is the package this app
// actually declares. NOTE: it serializes through the DOM (ProseMirror
// DOMSerializer), so it needs a document — fine in the Tauri webview and in
// jsdom tests, but not in a bare node script.

import { generateHTML } from "@tiptap/react";
import type { JSONContent } from "@tiptap/react";
import { editorExtensions } from "../components/EditorPane";

/** Escape a string for safe interpolation into HTML text content. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Exports are theme-independent: ALWAYS light colors, regardless of the
// app's UI theme — an exported document is for print/sharing, not the app.
const EXPORT_CSS = `
  body {
    font-family: Georgia, "Times New Roman", serif;
    color: #1a1a1a;
    background: #ffffff;
    max-width: 46rem;
    margin: 2rem auto;
    padding: 0 1.5rem;
    line-height: 1.55;
  }
  h1, h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 0.5em; }
  table { border-collapse: collapse; margin: 1em 0; }
  table[data-maelstrom-table-layout="fit"] { width: 100%; table-layout: fixed; }
  table[data-maelstrom-table-layout="fit"] th,
  table[data-maelstrom-table-layout="fit"] td {
    overflow-wrap: anywhere;
    padding: 0.28em 0.35em;
    line-height: 1.15;
  }
  table[data-maelstrom-table-layout="fit"] th { white-space: normal; }
  table[data-maelstrom-table-layout="scroll"] { width: max-content; max-width: none; }
  table[data-maelstrom-table-scale="tiny"] { font-size: 0.58em; }
  table[data-maelstrom-table-scale="compact"] { font-size: 0.78em; }
  table[data-maelstrom-table-scale="large"] { font-size: 1.12em; }
  th, td { border: 1px solid #999; padding: 0.3em 0.6em; text-align: left; }
  th { background: #f0f0f0; }
  ul, ol { padding-left: 1.6em; }
  .indented-label-paragraph { margin-left: 1.6em; }
  img {
    max-width: 100%;
    height: auto;
    display: block;
    margin: 0.5em 0;
  }
  .sidebar-block {
    border-top: 2px solid #1a1a1a;
    border-bottom: 2px solid #1a1a1a;
    margin: 1.15em 0;
    padding: 0.55em 0;
  }
  .sidebar-block > :first-child { margin-top: 0; }
  .sidebar-block > :last-child { margin-bottom: 0; }
  .read-aloud-block {
    background: #e4e6f1;
    border-left: 4px solid #8b95b8;
    margin: 1.15em 0;
    padding: 0.65em 0.85em;
  }
  .read-aloud-block > :first-child { margin-top: 0; }
  .read-aloud-block > :last-child { margin-bottom: 0; }
`;

/**
 * Serialize a TipTap document (editor.getJSON()) to a complete standalone
 * HTML page. `title` is escaped and used as the page <title>.
 */
export function toHtml(doc: Record<string, unknown>, title = "Exported document"): string {
  const body = generateHTML(doc as JSONContent, editorExtensions);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${EXPORT_CSS}</style>
</head>
<body>
${body}
</body>
</html>
`;
}
