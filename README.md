# Maelstrom

A split-window desktop app for recomposing PDFs into clean, editable documents. Open a PDF on the left, select text, and **copy it (Ctrl+C) then paste it (Ctrl+V)** into the rich-text editor on the right — where it arrives *perfectly formatted*: bold, italic, headings, bullet lists, and tables (including spanning/merged cells) are reconstructed from the PDF's font metadata and layout geometry, not guessed from plain text. Drag-and-drop images, organize the result into chapters, tweak the recomposition with a user-editable rules engine, and export to Markdown, HTML, DOCX, or PDF. Autosaves continuously (with crash recovery). Dark mode included (with a dark-reading filter for the PDF pane).

**Status:** working prototype. PDF layout heuristics vary by source file, so some documents still need manual cleanup after import.

## Documentation

- **[docs/USER-GUIDE.md](docs/USER-GUIDE.md)** — how to use every feature (selection, sending, rules, projects, exports, dark mode).
- **[docs/SETUP.md](docs/SETUP.md)** — running on a new machine: the prebuilt installer (no dev tools needed) or full developer setup with both Rust toolchain options and troubleshooting.

## Dev setup

Requirements:

- Node.js >= 22.13
- Rust with the **MSVC** toolchain (`rust-toolchain.toml` pins `stable-x86_64-pc-windows-msvc`) plus the Visual Studio C++ Build Tools. MSVC is Tauri's officially supported Windows toolchain and has no path restrictions. (The repo previously used the GNU toolchain, which can't handle spaces in the path — see `docs/SETUP.md` if you need that route.)

```sh
cd app
npm install
npm run tauri dev
```

Tests (Vitest):

```sh
cd app
npm test
```

## Project files

Work is saved as a `.pdfrc.json` project file containing the source PDF path, the current page, the editor document (TipTap JSON), and your rule set — everything needed to resume a session. PDFs themselves are never copied into the project.

## Architecture

- **Pipeline** (`app/src/pipeline/`): PDF text fragments → table-first detection (`tableRegions.ts`, with colSpan for merged cells) → columns → paragraphs → classification (headings, lists, drop caps, via a per-document font profile) → user rules → editor-ready JSON.
- **Shell**: Tauri 2 (Rust) hosting a React 19 + Vite frontend. pdf.js renders the PDF pane and provides the **text layer** for smooth selection; the selection is mapped back to font-carrying fragments by geometry.
- **Capture**: copying a PDF selection writes reconstructed rich HTML to the clipboard, so a plain **Ctrl+V** pastes it formatted (into the editor or any app).
- **Editor**: TipTap (ProseMirror) rich-text editor with image drag-and-drop (embedded as data URLs). Continuous autosave to the project file, or to a crash-recovery file before one is named. Exporters for Markdown/HTML/DOCX (`docx`) and PDF (print stylesheet).
