# Maelstrom — User Guide

Maelstrom is a three-panel app: projects live in a narrow rail on the far left,
the PDF viewer sits in the main middle panel, and the document editor is on the
right. Select text in the PDF, **copy it, and paste it into the editor** — the
formatting you *see* in the PDF (bold, italics, headings, bullet lists,
super/subscripts, tables) is reconstructed as clean, editable content. Drop in
images, build up a chapter, and export to Word, Markdown, HTML, or PDF.

---

## 1. Getting started

1. Click **Open PDF** — the button sits at the top of the **left** pane, above
   where the PDF appears.
2. The PDF renders on the left. Navigate with the **‹ ›** buttons or type a page
   number; zoom with **− / +** (50%–300%).
3. Use the **Projects** rail on the far left to create, select, rename, and
   delete Maelstrom projects. Type a name into the draft box before clicking
   **Create Project**.
4. The right pane is your document. It starts empty (or restores your last
   unsaved work — see §6).

> When you open a large PDF, the app spends a moment sampling ~10 pages in the
> background to learn the document's "font roles" (which font is body text,
> which are headings, which are tables). Pastes made before that finishes use a
> profile built from the selection itself.

## 2. Selecting text

**Click and drag** over the text in the PDF, exactly like in any reader or in a
browser. The highlight lands on the words and selection is smooth (it uses the
same text layer Chrome's PDF viewer does).

- The top bar shows how many text fragments are selected.
- **Esc** clears the selection (when you're working in the PDF pane).
- Scanned, image-only PDFs have no text layer and can't be selected — the app
  is built for digital-born PDFs.

## 3. Copy → paste (the main workflow)

1. **Select** text in the PDF.
2. **Ctrl+C** — this copies the selection as *formatted* content.
3. Click into the right pane where you want it and press **Ctrl+V**.

The text arrives **already formatted**: reading order recovered (a two-column
page flows into one column), paragraphs reflowed and de-hyphenated,
bold/italic/headings/bullets/super-subscripts mapped from the PDF's font data,
and tables rebuilt into real tables. Because the formatted content is placed on
the clipboard, you can also paste it straight into **Word** or any rich editor.

> **Alternative:** with a selection active you can click **Send to editor →**
> (or press **Ctrl+Shift+V**) to append it to the *end* of your document instead
> of at the cursor. **Paste last as plain text** re-inserts the last send with no
> formatting, if a reconstruction ever comes out wrong.

### Tips for best results

- **Tables:** drag-select the whole table, including its header row and title.
  Full-width tables now rebuild correctly as a single table (spanning cells,
  titles, and footnotes included).
- Selecting whole pages works — page furniture (page numbers, margin banners)
  is stripped automatically.

## 4. Headings, chapters, and the outline

- Make a line a heading with the **H1–H4** toolbar buttons. Pasted headings are
  detected automatically from the PDF's fonts.
- The **outline rail** (left edge of the editor) lists every chapter (H1) and
  section. Click an entry to jump there; the chevron collapses the rail.
- To mark selected text as a sidebar, select the paragraph or section in the
  editor and click **▭** or press **Ctrl+Alt+S**. The selected block gets a
  solid line above and below it. Markdown, HTML, Word, and PDF exports preserve
  the visual separation.

## 5. Images

- **Drag an image file** (PNG, JPG, …) from your file manager and drop it
  anywhere in the editor — it embeds at the drop point.
- Or **copy an image** and **Ctrl+V** it into the editor — it embeds at the
  cursor.

Images are stored inside the document, so they save with your project, survive
crashes (§6), and appear in HTML and PDF exports.

## 6. Saving — autosave & projects

**Your work is saved automatically.** A save happens about a second after every
paste or edit, so a crash loses essentially nothing:

- **Before you've named a project,** changes go to a hidden recovery file. If the
  app closes or crashes with unsaved work, it's **restored automatically** next
  launch (you'll see a "Recovered your unsaved work" banner).
- **To organize by chapter,** use the far-left **Projects** rail. Type a chapter
  name in the draft box and click **Create Project** for a fresh named project.
  Maelstrom stores the project internally and adds it to the rail; no Windows
  file picker is shown for project creation.
- Project rows stay listed down the rail. Click a row to reopen that project.
  **Rename** renames the project. **Delete** deletes the internal Maelstrom
  project file; it does not delete the source PDF.
- Drag the vertical divider between the project rail and PDF pane to widen or
  narrow the project list. The width is remembered.

A `.pdfrc.json` project stores everything: your document (with images), your
rules, the PDF's path, and your reading position. The dot beside the current
project name in the rail shows state: green = saved, amber = unsaved, gray = no
project file yet. On launch, Maelstrom reopens the last active project. The
recovery banner is only for unnamed work that has not been put into a project.

## 7. The rules engine (optional)

Click **Rules** to open the rules panel. Rules are small pattern → action pairs
that run after automatic detection on every send — a way to teach the app
document-specific conventions. You usually won't need them; the automatic
formatting handles most cases.

Built-in rules (toggleable): **Bold run-in heads** (`Relations:` → bold),
**Strip page folios**, **Table captions bold**. Add your own as JSON:

```json
{
  "name": "Italicize parenthetical examples",
  "match": "\\((for example[^)]*)\\)",
  "scope": "paragraph",
  "action": { "italic": "$1" },
  "enabled": true
}
```

`match` is a JS regex; `scope` is `"paragraph-start"` (body only) or
`"paragraph"` (incl. headings); `action` is `{"bold":"$1"}` / `{"italic":"$1"}` /
`{"heading":2}` / `{"strip":true}`. Invalid regexes are skipped. Changes apply on
the **next** send.

## 8. Exporting

**Export ▾** offers four formats from the same document:

- **Markdown (.md)** — headings, bold/italic, lists, pipe tables.
- **HTML (.html)** — one self-contained page, images included.
- **Word (.docx)** — real heading styles, tables with shaded headers, lists,
  super/subscripts.
- **PDF (print…)** — opens the system print dialog; choose **Microsoft Print to
  PDF**. Images included.

Exports always come out light-themed, regardless of dark mode.

## 9. Dark mode & night reading

- **☾ / ☀** (top right) toggles dark mode for the whole app; remembered.
- **◐** (PDF toolbar) inverts the PDF page colors for late-night reading — a
  display filter only; selections and pastes are unaffected.

## 10. Keyboard reference

| Keys | Action |
|---|---|
| Ctrl+C | Copy the PDF selection as **formatted** content |
| Ctrl+V | Paste into the editor (formatted text, or an image) at the cursor |
| Ctrl+Shift+V | Send selection to the **end** of the document |
| Esc | Clear the PDF selection |
| Ctrl+Z / Ctrl+Y | Undo / redo in the editor |
| Ctrl+B / Ctrl+I | Bold / italic in the editor |
| Ctrl+Alt+S | Toggle sidebar lines around the selected editor block |

## 11. Known limitations

- A super-header that spans columns (e.g. "Bonus Spells (by Spell Level)" sitting
  above a group of table columns) is dropped; the table's main title and rows
  come through correctly.
- Markdown and Word exports may not yet carry embedded images (HTML and PDF do).
- Chapter reordering by drag isn't implemented — cut/paste the section instead.
- The rules panel applies changes on the next send; there's no live preview yet.
