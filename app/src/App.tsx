import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Editor } from "@tiptap/react";
import TopBar from "./components/TopBar";
import ProjectSidebar from "./components/ProjectSidebar";
import PdfPane from "./components/PdfPane";
import EditorPane, { editorExtensions } from "./components/EditorPane";
import TableInsertDialog from "./components/TableInsertDialog";
import { generateHTML } from "@tiptap/react";
import RulesPanel from "./components/RulesPanel";
import { openPdfDialog, loadPdf } from "./pdf/loader";
import { buildProfileFromDoc } from "./pdf/fragments";
import { buildFontProfile } from "./pipeline/profile";
import { buildInsertable, plainTextToParagraphs, pushPlainText } from "./send";
import { BUILTIN_RULES } from "./pipeline/rules";
import type { Rule } from "./pipeline/rules";
import {
  saveProjectTo,
  parseProject,
  PROJECT_EXT,
  createManagedProjectPath,
  deleteManagedProject,
  listProjectEntries,
  openProjectFromPath,
  projectNameFromPath,
  rememberProjectEntry,
  reorderProjectEntries,
  renameManagedProject,
  sanitizeProjectName,
  setProjectGroupEntry,
  createBookEntry,
  deleteBookEntry,
  renameBookEntry,
  ensureBooksForChapters,
  chaptersInBook,
  projectLabelWithinGroup,
  materializeChapterGroups,
  reorderBooks,
} from "./project";
import type { ProjectFile, ProjectListEntry, BookEntry } from "./project";
import { toMarkdown } from "./export/markdown";
import type { DocNode } from "./export/markdown";
import { toHtml } from "./export/html";
import { toDocx } from "./export/docx";
import { Packer } from "docx";
import { applyTheme, storeTheme } from "./theme";
import type { Theme } from "./theme";
import { save, open as openDialog } from "@tauri-apps/plugin-dialog";
import { writeFile, writeTextFile, readTextFile, exists, mkdir, remove } from "@tauri-apps/plugin-fs";
import { zipSync, strToU8 } from "fflate";
import { appDataDir, join } from "@tauri-apps/api/path";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { DragDropEvent } from "@tauri-apps/api/webview";
import type { Fragment, FontProfile } from "./pipeline/types";
import type { TableInsertNode } from "./tablePaste";
import "./App.css";
import "./export/print.css";

/** Duration of the Send button's success flash (ms); matches App.css. */
const SEND_FLASH_MS = 600;

/** Autosave cadence; only fires when a project path is set AND dirty. */
const AUTOSAVE_MS = 30_000;

/** Debounce for save-on-edit — fires shortly after every paste/edit so a crash
 * loses at most this much work. */
const EDIT_SAVE_DEBOUNCE_MS = 800;

/** Crash-recovery file (in the app data dir), used as the autosave target
 * before the user has named a project with Save As. */
const RECOVERY_FILE = "recovery.pdfrc.json";
const LAST_PROJECT_PATH_KEY = "maelstrom.lastProjectPath";

/** Absolute path of the crash-recovery file, creating the app data dir if
 * needed. Returns null if it can't be resolved (recovery is best-effort). */
async function recoveryFilePath(): Promise<string | null> {
  try {
    const dir = await appDataDir();
    await mkdir(dir, { recursive: true }).catch(() => {});
    return await join(dir, RECOVERY_FILE);
  } catch {
    return null;
  }
}

const MIN_LEFT_PCT = 20;
const MAX_LEFT_PCT = 80;
const PROJECT_RAIL_WIDTH_KEY = "maelstrom.projectRailWidth";
const DEFAULT_PROJECT_RAIL_WIDTH = 220;
const MIN_PROJECT_RAIL_WIDTH = 180;
const MAX_PROJECT_RAIL_WIDTH = 480;

function storedProjectRailWidth(): number {
  const raw = window.localStorage.getItem(PROJECT_RAIL_WIDTH_KEY);
  const value = raw ? Number(raw) : DEFAULT_PROJECT_RAIL_WIDTH;
  if (!Number.isFinite(value)) return DEFAULT_PROJECT_RAIL_WIDTH;
  return Math.min(MAX_PROJECT_RAIL_WIDTH, Math.max(MIN_PROJECT_RAIL_WIDTH, value));
}

function firstPdfPath(paths: readonly string[]): string | null {
  return paths.find((path) => path.toLowerCase().endsWith(".pdf")) ?? null;
}

function fileDropPath(file: File): string | null {
  const withPath = file as File & { path?: string };
  return typeof withPath.path === "string" && withPath.path.toLowerCase().endsWith(".pdf")
    ? withPath.path
    : null;
}

function dropPositionInElement(position: { x: number; y: number } | undefined, element: HTMLElement | null): boolean {
  if (!element || !position) return false;
  const rect = element.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const x = position.x / dpr;
  const y = position.y / dpr;
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

async function clearRecoveryFile(): Promise<void> {
  const path = await recoveryFilePath();
  if (!path) return;
  try {
    if (await exists(path)) await remove(path);
  } catch {
    /* recovery cleanup is best-effort */
  }
}

interface LoadedPdf {
  doc: PDFDocumentProxy;
  /** Absolute source path — persisted in the project file. */
  path: string;
  fileName: string;
  destroy: () => Promise<void>;
}

function App() {
  const [leftWidth, setLeftWidth] = useState(50);
  const [projectRailWidth, setProjectRailWidth] = useState(storedProjectRailWidth);
  /** UI theme (Task 24). main.tsx already applied the resolved theme to
   * document.documentElement before render — initialize from there so the
   * state and the DOM can't disagree on mount. */
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const [pdf, setPdf] = useState<LoadedPdf | null>(null);
  const [profile, setProfile] = useState<FontProfile | null>(null);
  const [selection, setSelection] = useState<Fragment[]>([]);
  /** Plain-text ring buffer: last N sends' reading-order text, most recent
   * first. The never-destructive guarantee — even if structured recompose
   * mangles a send, its raw text is recoverable. */
  const [plainTextBuffer, setPlainTextBuffer] = useState<string[]>([]);
  /** Send button success flash (CSS class, ~600ms). */
  const [sendFlash, setSendFlash] = useState(false);
  /** Bumped after a successful send; SelectionLayer clears its visual
   * selection when this changes (visual feedback the send went through). */
  const [selectionClearSignal, setSelectionClearSignal] = useState(0);
  const flashTimerRef = useRef<number | undefined>(undefined);
  const contentRowRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  /** Monotonic load id: lets late async results from a replaced doc be discarded. */
  const loadSeqRef = useRef(0);
  /** Mirror of `pdf` so the unmount cleanup can destroy without re-running on change. */
  const pdfRef = useRef<LoadedPdf | null>(null);
  /** TipTap editor instance, lifted from EditorPane via onEditorReady.
   * Task 17's "Send to editor" reads editorRef.current.commands.insertContent.
   * A ref (not state) because nothing in App re-renders off it. */
  const editorRef = useRef<Editor | null>(null);
  const tableInsertPosRef = useRef<number | null>(null);
  const [tableDialogOpen, setTableDialogOpen] = useState(false);
  const [pdfDropActive, setPdfDropActive] = useState(false);

  // ---- Project persistence state (Task 19) ----
  /** Path of the open .pdfrc.json project, or null before the first Save As. */
  const [projectPath, setProjectPath] = useState<string | null>(null);
  // Pin every chapter to an explicit, permanent book on startup so a rename can
  // never re-file it by guessing from the name.
  const [projectEntries, setProjectEntries] = useState<ProjectListEntry[]>(() => materializeChapterGroups());
  /** Books (top-level containers). Seeded from existing chapters' groups so the
   * flat pre-container list migrates into books automatically. */
  const [books, setBooks] = useState<BookEntry[]>(() => ensureBooksForChapters(listProjectEntries()));
  /** Editable name used before a project file exists. */
  const [draftProjectName, setDraftProjectName] = useState("");
  /** Active recompose rules; persisted in the project file. */
  const [rules, setRules] = useState<Rule[]>(BUILTIN_RULES);
  /** Unsaved-changes flag. State drives the TopBar dot; the ref lets the
   * autosave interval / beforeunload handler read it without resubscribing. */
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  /** Dirty GENERATION counter — bumped on every markDirty. Async saves capture
   * it before writing and only clear the flag if it is unchanged after, so an
   * edit made while a save is in flight is never silently marked clean. */
  const dirtyGenRef = useRef(0);
  /** Dismissible warning banner under the top bar (missing PDF, dropped rules). */
  const [projectWarning, setProjectWarning] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  /** Page PdfPane shows when the next doc loads (project restore). */
  const [restorePage, setRestorePage] = useState(1);
  /** Current 1-based PDF page, mirrored from PdfPane for snapshots. */
  const currentPageRef = useRef(1);
  // Ref mirrors so buildSnapshot/autosave stay referentially stable.
  const projectPathRef = useRef(projectPath);
  projectPathRef.current = projectPath;
  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  /** Bumped on every edit; drives the debounced save-on-edit effect. setDirty
   * alone can't, because React skips the re-render when dirty is already true. */
  const [saveTick, setSaveTick] = useState(0);
  /** True once the TipTap editor exists — gates crash-recovery restore. */
  const [editorReady, setEditorReady] = useState(false);

  const markDirty = useCallback(() => {
    dirtyGenRef.current += 1;
    dirtyRef.current = true;
    setDirty(true);
    setSaveTick((t) => t + 1);
  }, []);

  const clearDirty = useCallback(() => {
    dirtyRef.current = false;
    setDirty(false);
  }, []);

  const handleEditorReady = useCallback(
    (editor: Editor) => {
      editorRef.current = editor;
      // Any edit marks the project dirty. off() first so a StrictMode
      // double-invoke can't stack duplicate listeners.
      editor.off("update", markDirty);
      editor.on("update", markDirty);
      setEditorReady(true);
    },
    [markDirty],
  );

  const handleRulesChange = useCallback(
    (next: Rule[]) => {
      setRules(next);
      markDirty();
    },
    [markDirty],
  );

  const handlePageChange = useCallback(
    (pageNo: number) => {
      // Only a real page change dirties the project — the notification that
      // fires right after a (re)load reports the page we already expected.
      if (pageNo !== currentPageRef.current) markDirty();
      currentPageRef.current = pageNo;
    },
    [markDirty],
  );

  /** Send the current PDF selection through the recompose pipeline into the
   * editor. Content is APPENDED at the document end rather than inserted at
   * the cursor: selections build a document progressively (select → send →
   * select → send), so append is the predictable default. Insert-at-cursor is
   * a v2 nicety. */
  const handleSendToEditor = useCallback(() => {
    if (selection.length === 0) return;
    const editor = editorRef.current;
    // Guard isDestroyed: the ref can outlive a torn-down editor instance.
    if (!editor || editor.isDestroyed) return;

    // FALLBACK: the document-wide profile builds asynchronously after load —
    // if the user selects and sends before it resolves, derive a profile from
    // the selection itself. A selection-local profile misjudges headings and
    // tables more often (less context), but it beats dropping the send.
    let prof = profile;
    if (!prof) {
      try {
        prof = buildFontProfile(selection);
      } catch (err) {
        console.error("Send to editor: no usable font profile:", err);
        return;
      }
    }

    const insertable = buildInsertable(selection, prof, rules);
    if (!insertable) return; // pipeline produced nothing (e.g. all-marginalia)

    editor
      .chain()
      .focus()
      .insertContentAt(editor.state.doc.content.size, insertable.content)
      .run();

    // Never-destructive guarantee: keep the raw plain text of the last sends.
    setPlainTextBuffer((buf) => pushPlainText(buf, insertable.plainText));

    // Success feedback: clear the PDF selection and flash the Send button.
    setSelection([]);
    setSelectionClearSignal((n) => n + 1);
    setSendFlash(true);
    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setSendFlash(false), SEND_FLASH_MS);
  }, [selection, profile, rules]);

  // Clear a pending flash timer on unmount.
  useEffect(() => () => window.clearTimeout(flashTimerRef.current), []);

  /** Insert the most recent send's plain text as bare paragraphs — the escape
   * hatch when structured recompose got something wrong. */
  const handlePasteLastPlain = useCallback(() => {
    const text = plainTextBuffer[0];
    const editor = editorRef.current;
    if (!text || !editor || editor.isDestroyed) return;
    const paras = plainTextToParagraphs(text);
    if (paras.length === 0) return;
    editor.chain().focus().insertContentAt(editor.state.doc.content.size, paras).run();
  }, [plainTextBuffer]);

  const handleOpenTableDialog = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    tableInsertPosRef.current = editor.state.selection.from;
    setTableDialogOpen(true);
  }, []);

  const handleInsertTable = useCallback((content: TableInsertNode[]) => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    const size = editor.state.doc.content.size;
    const pos = Math.min(tableInsertPosRef.current ?? editor.state.selection.from, size);
    editor.chain().focus().insertContentAt(pos, content).run();
    tableInsertPosRef.current = null;
    setTableDialogOpen(false);
  }, []);

  // Ctrl+Shift+V triggers the same send. Document-level so it works with
  // focus in the editor pane; scoped to a non-empty selection so the
  // browser's native paste-without-formatting still works otherwise.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return;
      if (e.key !== "V" && e.key !== "v") return;
      if (selection.length === 0) return;
      e.preventDefault();
      handleSendToEditor();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [handleSendToEditor, selection.length]);

  // Plain Ctrl+C over a PDF selection writes RICH HTML to the clipboard, built
  // by running the recompose pipeline on the selection. A plain Ctrl+V in the
  // editor (or any app — Word, etc.) then pastes it FORMATTED via the native
  // HTML paste path, matching the "select → copy → paste → formatted" mental
  // model. Only overrides copy when the active window selection actually lives
  // in the PDF pane, so copying from the editor or elsewhere is untouched.
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      if (selection.length === 0) return;
      const sel = window.getSelection();
      const pdfPane = document.getElementById("pdf-pane");
      const inPdfPane =
        !!sel &&
        !sel.isCollapsed &&
        !!pdfPane &&
        (pdfPane.contains(sel.anchorNode) || pdfPane.contains(sel.focusNode));
      if (!inPdfPane) return; // editor / other copies keep default behavior

      let prof = profile;
      if (!prof) {
        try {
          prof = buildFontProfile(selection);
        } catch {
          return; // no usable profile — let the default copy proceed
        }
      }
      const insertable = buildInsertable(selection, prof, rules);
      if (!insertable) return;
      const html = generateHTML(
        { type: "doc", content: insertable.content } as Parameters<typeof generateHTML>[0],
        editorExtensions,
      );
      e.clipboardData?.setData("text/html", html);
      e.clipboardData?.setData("text/plain", insertable.plainText);
      e.preventDefault();
      // pdf.js's TextLayerBuilder installs its OWN copy handler on the text
      // layer that overwrites the clipboard with plain text. Capture phase +
      // stopPropagation here keeps our rich-HTML copy authoritative; when we
      // don't handle (editor/other copies) we never reach this and the default
      // path runs untouched.
      e.stopPropagation();
    };
    // Capture phase so we run before TextLayerBuilder's bubble-phase handler.
    document.addEventListener("copy", onCopy, true);
    return () => document.removeEventListener("copy", onCopy, true);
  }, [selection, profile, rules]);

  const loadFromPath = useCallback(async (path: string, startPage = 1) => {
    const seq = ++loadSeqRef.current;
    const { doc, destroy } = await loadPdf(path);
    if (seq !== loadSeqRef.current) {
      // A newer load superseded us while parsing — drop this doc.
      void destroy().catch(() => {});
      return;
    }
    const fileName = path.split(/[\\/]/).pop() ?? path;
    // Destroy the previous document before swapping in the new one.
    void pdfRef.current?.destroy().catch(() => {});
    pdfRef.current = { doc, path, fileName, destroy };
    // Page PdfPane should open on (project restore passes the saved page;
    // plain Open PDF starts at 1). Batched with setPdf, so PdfPane sees the
    // new initialPage and the new doc in the same commit.
    setRestorePage(startPage);
    currentPageRef.current = startPage;
    setPdf(pdfRef.current);
    setProfile(null);
    setSelection([]);
    // Build the font profile in the background — don't block first render.
    // Guard against the stale-profile race: a late-resolving profile from a
    // replaced doc must not overwrite the current doc's profile.
    buildProfileFromDoc(doc)
      .then((p) => {
        if (loadSeqRef.current === seq) setProfile(p);
      })
      .catch((err) => {
        if (loadSeqRef.current === seq) {
          setProjectWarning(
            "Font analysis failed for this PDF — sends will use a selection-local profile, which may misjudge headings.",
          );
          console.error("Font profile build failed:", err);
        }
      });
  }, []);

  // Release the loaded document on unmount.
  useEffect(() => {
    return () => {
      void pdfRef.current?.destroy().catch(() => {});
      pdfRef.current = null;
    };
  }, []);

  const handleOpenPdf = useCallback(async () => {
    try {
      const path = await openPdfDialog();
      if (path) {
        await loadFromPath(path);
        markDirty(); // the project's pdfPath changed
      }
    } catch (err) {
      setProjectWarning(`Could not open PDF: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [loadFromPath, markDirty]);

  const handleDroppedPdfPath = useCallback(
    async (path: string | null) => {
      if (!path) {
        setProjectWarning("Drop a .pdf file into the PDF pane.");
        return;
      }
      try {
        await loadFromPath(path);
        markDirty();
      } catch (err) {
        setProjectWarning(`Could not open dropped PDF: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [loadFromPath, markDirty],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload as DragDropEvent;
          const pdfPane = document.getElementById("pdf-pane");
          if (payload.type === "enter" || payload.type === "over") {
            setPdfDropActive(dropPositionInElement(payload.position, pdfPane));
          } else if (payload.type === "drop") {
            const inPane = dropPositionInElement(payload.position, pdfPane);
            setPdfDropActive(false);
            if (inPane) void handleDroppedPdfPath(firstPdfPath(payload.paths));
          } else if (payload.type === "leave") {
            setPdfDropActive(false);
          }
        });
        if (disposed) unlisten();
      } catch {
        /* Browser preview has no Tauri drag/drop API; HTML drag/drop below still handles visual feedback. */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handleDroppedPdfPath]);

  // ---- Project save / open / autosave ----

  /** Everything the project file persists, read from refs so the callback is
   * stable (the autosave interval and beforeunload handler capture it once). */
  const buildSnapshot = useCallback((): Omit<ProjectFile, "version"> => {
    const editor = editorRef.current;
    return {
      pdfPath: pdfRef.current?.path ?? null,
      currentPage: currentPageRef.current,
      editorJSON:
        editor && !editor.isDestroyed
          ? (editor.getJSON() as unknown as Record<string, unknown>)
          : { type: "doc" },
      rules: rulesRef.current,
    };
  }, []);

  /** Save-on-edit: write the current snapshot to the project file if one is set,
   * otherwise to the crash-recovery file. Best-effort — failures only log. */
  const autosaveNow = useCallback(async () => {
    const snap = buildSnapshot();
    const gen = dirtyGenRef.current;
    const path = projectPathRef.current;
    try {
      if (path) {
        await saveProjectTo(path, snap);
        await clearRecoveryFile();
        if (dirtyGenRef.current === gen) clearDirty();
      } else {
        const rp = await recoveryFilePath();
        if (rp) await saveProjectTo(rp, snap); // recovery backup; keep dirty state
      }
    } catch (err) {
      console.error("Autosave failed:", err);
    }
  }, [buildSnapshot, clearDirty]);

  // Debounced save after every paste/edit (saveTick bumps on each markDirty).
  useEffect(() => {
    if (saveTick === 0) return; // nothing edited yet
    const t = window.setTimeout(() => void autosaveNow(), EDIT_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [saveTick, autosaveNow]);

  /** Create a NEW named project in Maelstrom's internal project folder: no
   * Windows save dialog. One project per chapter. */
  /** Create a new chapter document inside `bookName`, clear the editor, and
   * make it the active project. Shared by Create Project (book + first chapter)
   * and the per-book "+ Add chapter" action. */
  const createChapterInBook = useCallback(
    async (bookName: string, chapterName: string) => {
      const path = await createManagedProjectPath(chapterName);
      // Start fresh: clear the editor (PDF and rules stay so you keep working
      // from the same book). false = don't emit the update that marks dirty.
      const editor = editorRef.current;
      if (editor && !editor.isDestroyed) editor.commands.clearContent(false);
      setProjectPath(path);
      await saveProjectTo(path, buildSnapshot());
      await clearRecoveryFile();
      rememberProjectEntry(path, chapterName);
      const entries = setProjectGroupEntry(path, bookName); // file under the book
      setProjectEntries(entries);
      setBooks(ensureBooksForChapters(entries));
      clearDirty();
    },
    [buildSnapshot, clearDirty],
  );

  /** "Create Project" now makes a BOOK (the top-level container) plus a first
   * "Untitled" chapter inside it so you can start typing right away. */
  const handleCreateProject = useCallback(async () => {
    try {
      const bookName = sanitizeProjectName(draftProjectName);
      setBooks(createBookEntry(bookName));
      setDraftProjectName("");
      await createChapterInBook(bookName, "Untitled");
    } catch (err) {
      console.error("Create project failed:", err);
      setProjectWarning(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [createChapterInBook, draftProjectName]);

  const handleAddChapter = useCallback(
    async (bookName: string) => {
      try {
        if (dirtyRef.current) await autosaveNow();
        await createChapterInBook(bookName, "Untitled");
      } catch (err) {
        console.error("Add chapter failed:", err);
        setProjectWarning(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [autosaveNow, createChapterInBook],
  );

  const handleRenameBook = useCallback((oldName: string) => {
    const nextName = window.prompt("Book name", oldName);
    if (nextName === null) return;
    const cleaned = sanitizeProjectName(nextName);
    if (cleaned === oldName) return;
    const { books: nextBooks, entries } = renameBookEntry(oldName, cleaned);
    setBooks(nextBooks);
    setProjectEntries(entries);
  }, []);

  const handleDeleteBook = useCallback((name: string) => {
    if (chaptersInBook(projectEntries, name).length > 0) {
      setProjectWarning(`"${name}" still has chapters — delete or move them first.`);
      return;
    }
    if (!window.confirm(`Remove the empty book "${name}"?`)) return;
    setBooks(deleteBookEntry(name));
  }, [projectEntries]);

  /** Export a whole project (book): every chapter as a self-contained HTML
   * file written into a chosen folder, plus a single <book>.zip of the same
   * files. Chapters are numbered in rail order. */
  const handleExportProject = useCallback(
    async (bookName: string) => {
      const chapters = chaptersInBook(projectEntries, bookName);
      if (chapters.length === 0) {
        setProjectWarning(`"${bookName}" has no chapters to export.`);
        return;
      }
      try {
        if (dirtyRef.current) await autosaveNow(); // flush the open chapter to disk
        const destRoot = await openDialog({ directory: true, multiple: false, title: `Export "${bookName}" to…` });
        if (typeof destRoot !== "string") return; // cancelled
        const safeBook = sanitizeProjectName(bookName);
        const folder = await join(destRoot, safeBook);
        await mkdir(folder, { recursive: true }).catch(() => {});
        const zipFiles: Record<string, Uint8Array> = {};
        const pad = String(chapters.length).length;
        for (let i = 0; i < chapters.length; i++) {
          const entry = chapters[i];
          const label = projectLabelWithinGroup(entry.name, bookName);
          const { project } = await openProjectFromPath(entry.path);
          const html = toHtml(project.editorJSON, label);
          const fileName = `${String(i + 1).padStart(pad, "0")} - ${sanitizeProjectName(label)}.html`;
          await writeTextFile(await join(folder, fileName), html);
          zipFiles[fileName] = strToU8(html);
        }
        const zip = zipSync(zipFiles);
        await writeFile(await join(destRoot, `${safeBook}.zip`), zip);
        setProjectWarning(
          `Exported ${chapters.length} chapter(s) of "${bookName}" to ${folder} (and ${safeBook}.zip).`,
        );
      } catch (err) {
        console.error("Export project failed:", err);
        setProjectWarning(`Export project failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [autosaveNow, projectEntries],
  );

  const applyOpenedProject = useCallback(async (result: {
    path: string;
    project: ProjectFile;
    warnings: string[];
  }) => {
    const { path, project, warnings } = result;
    const notes = [...warnings];

    // The opened project replaces the WHOLE workspace. Drop any currently
    // loaded PDF up front — if the project has no pdfPath (or it fails to
    // load below), a leftover doc would otherwise leak its path/page into
    // this project's next save. Bumping loadSeq also invalidates any
    // in-flight load/profile build from before the open.
    loadSeqRef.current += 1;
    void pdfRef.current?.destroy().catch(() => {});
    pdfRef.current = null;
    setPdf(null);
    setProfile(null);
    setSelection([]);

    const editor = editorRef.current;
    if (editor && !editor.isDestroyed) {
      try {
        // errorOnInvalidContent: without it, TipTap v3 swaps garbage JSON for
        // an EMPTY doc with only a console.warn — which we'd then persist over
        // the user's real content. emitUpdate: false keeps the restore from
        // firing the "update" listener that marks the project dirty.
        editor.commands.setContent(
          project.editorJSON as Parameters<typeof editor.commands.setContent>[0],
          { emitUpdate: false, errorOnInvalidContent: true },
        );
      } catch (err) {
        console.error("Project editor content failed to restore:", err);
        editor.commands.clearContent(false); // false = don't emit update
        notes.push("Project content could not be fully restored; the editor was reset.");
      }
    }
    setRules(project.rules);
    setProjectPath(path);
    setDraftProjectName("");
    currentPageRef.current = project.currentPage;

    if (project.pdfPath) {
      try {
        await loadFromPath(project.pdfPath, project.currentPage);
      } catch (err) {
        console.error("Project PDF failed to load:", err);
        notes.push(`PDF not found or unreadable: ${project.pdfPath}`);
      }
    }
    clearDirty(); // freshly opened — everything on screen is what's on disk
    setProjectEntries((entries) =>
      rememberProjectEntry(
        path,
        entries.find((entry) => entry.path === path)?.name ?? projectNameFromPath(path),
      ),
    );
    setProjectWarning(notes.length > 0 ? notes.join(" • ") : null);
  }, [loadFromPath, clearDirty]);

  useEffect(() => {
    if (projectPath) {
      window.localStorage.setItem(LAST_PROJECT_PATH_KEY, projectPath);
    }
  }, [projectPath]);

  // Startup restore: prefer the last active saved project. The recovery file is
  // only for unnamed work; once a project exists, stale recovery should not win.
  const startupRestoredRef = useRef(false);
  useEffect(() => {
    if (!editorReady || startupRestoredRef.current) return;
    startupRestoredRef.current = true;
    void (async () => {
      if (projectPathRef.current) return;

      const savedPath =
        window.localStorage.getItem(LAST_PROJECT_PATH_KEY) ??
        listProjectEntries()[0]?.path ??
        null;
      if (savedPath) {
        try {
          await applyOpenedProject(await openProjectFromPath(savedPath));
          return;
        } catch (err) {
          console.error("Saved project restore failed:", err);
          window.localStorage.removeItem(LAST_PROJECT_PATH_KEY);
        }
      }

      const rp = await recoveryFilePath();
      if (!rp || !(await exists(rp))) return;
      try {
        const { project } = parseProject(await readTextFile(rp));
        const content = (project.editorJSON as { content?: unknown }).content;
        if (!Array.isArray(content) || content.length === 0) return;
        const editor = editorRef.current;
        if (editor && !editor.isDestroyed) {
          editor.commands.setContent(
            project.editorJSON as Parameters<typeof editor.commands.setContent>[0],
            { emitUpdate: false, errorOnInvalidContent: true },
          );
        }
        setRules(project.rules);
        currentPageRef.current = project.currentPage;
        if (project.pdfPath) {
          try {
            await loadFromPath(project.pdfPath, project.currentPage);
          } catch {
            /* PDF moved/unavailable — the editor content is what matters */
          }
        }
        setProjectWarning(
          "Recovered unnamed work from the last session. Use Create Project to store it permanently.",
        );
      } catch (err) {
        console.error("Crash-recovery restore failed:", err);
      }
    })();
  }, [applyOpenedProject, editorReady, loadFromPath]);

  const handleSelectProject = useCallback(async (path: string) => {
    try {
      if (dirtyRef.current) await autosaveNow();
      const result = await openProjectFromPath(path);
      await applyOpenedProject(result);
    } catch (err) {
      console.error("Open project from rail failed:", err);
      setProjectWarning(
        `Could not open project: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }, [applyOpenedProject, autosaveNow]);

  const handleRenameProjectEntry = useCallback(async (path: string, currentName: string) => {
    const nextName = window.prompt("Chapter name", currentName);
    if (nextName === null) return;
    try {
      if (dirtyRef.current) await autosaveNow();
      const result = await renameManagedProject(path, nextName);
      setProjectEntries(result.entries);
      if (projectPathRef.current === path) setProjectPath(result.path);
    } catch (err) {
      console.error("Rename project failed:", err);
      setProjectWarning(
        `Could not rename project: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }, [autosaveNow]);

  const handleDeleteProject = useCallback(async (path: string, currentName: string) => {
    const confirmed = window.confirm(
      `Delete the chapter "${currentName}"? This removes the chapter document, but not the source PDF.`,
    );
    if (!confirmed) return;
    try {
      const wasActive = projectPathRef.current === path;
      setProjectEntries(await deleteManagedProject(path));
      if (wasActive) {
        window.localStorage.removeItem(LAST_PROJECT_PATH_KEY);
        setProjectPath(null);
        setDraftProjectName("");
        clearDirty();
        const editor = editorRef.current;
        if (editor && !editor.isDestroyed) editor.commands.clearContent(false);
      }
    } catch (err) {
      console.error("Delete project failed:", err);
      setProjectWarning(
        `Could not delete project: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }, [clearDirty]);

  const handleReorderProjects = useCallback((
    draggedPath: string,
    targetPath: string,
    position: "before" | "after",
  ) => {
    setProjectEntries((entries) => {
      const from = entries.findIndex((entry) => entry.path === draggedPath);
      const to = entries.findIndex((entry) => entry.path === targetPath);
      if (from < 0 || to < 0 || from === to) return entries;
      const next = [...entries];
      const [moved] = next.splice(from, 1);
      const shiftedTarget = from < to ? to - 1 : to;
      const insertAt = position === "after" ? shiftedTarget + 1 : shiftedTarget;
      next.splice(insertAt, 0, moved);
      return reorderProjectEntries(next.map((entry) => entry.path));
    });
  }, []);

  const handleMoveProjectToGroup = useCallback((path: string, group: string) => {
    const entries = setProjectGroupEntry(path, group);
    setProjectEntries(entries);
    setBooks(ensureBooksForChapters(entries));
  }, []);

  const handleReorderBooks = useCallback(
    (draggedName: string, targetName: string, position: "before" | "after") => {
      setBooks((bks) => {
        const names = bks.map((b) => b.name);
        const from = names.indexOf(draggedName);
        const to = names.indexOf(targetName);
        if (from < 0 || to < 0 || from === to) return bks;
        names.splice(from, 1);
        const shifted = from < to ? to - 1 : to;
        names.splice(position === "after" ? shifted + 1 : shifted, 0, draggedName);
        return reorderBooks(names);
      });
    },
    [],
  );

  // ---- Export (Task 20: markdown + HTML; Task 21: docx; PDF is Task 22) ----

  /** Default export filename stem: the project file's name without its
   * .pdfrc.json suffix, or "untitled" before the first save. */
  const exportStem = useCallback((): string => {
    const path = projectPathRef.current;
    if (!path) return "untitled";
    const base = path.split(/[\\/]/).pop() ?? path;
    return base.toLowerCase().endsWith(PROJECT_EXT)
      ? base.slice(0, -PROJECT_EXT.length)
      : base.replace(/\.[^.]+$/, "");
  }, []);

  const handleExport = useCallback(
    async (format: "md" | "html") => {
      const editor = editorRef.current;
      if (!editor || editor.isDestroyed) return;
      const doc = editor.getJSON() as unknown as DocNode;
      const stem = exportStem();
      try {
        const chosen = await save({
          defaultPath: `${stem}.${format}`,
          filters:
            format === "md"
              ? [{ name: "Markdown", extensions: ["md"] }]
              : [{ name: "HTML", extensions: ["html"] }],
        });
        if (!chosen) return; // dialog cancelled
        // Windows save dialogs don't reliably append the extension.
        const path = chosen.toLowerCase().endsWith(`.${format}`)
          ? chosen
          : `${chosen}.${format}`;
        const content =
          format === "md"
            ? toMarkdown(doc)
            : toHtml(doc as unknown as Record<string, unknown>, stem);
        await writeTextFile(path, content);
      } catch (err) {
        console.error("Export failed:", err);
        setProjectWarning(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [exportStem],
  );

  const handleExportMarkdown = useCallback(() => void handleExport("md"), [handleExport]);
  const handleExportHtml = useCallback(() => void handleExport("html"), [handleExport]);

  /** Word export: same shape as handleExport but binary — Packer.toBlob is
   * the docx browser path; the bytes go out through plugin-fs writeFile. */
  const handleExportDocx = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    const doc = editor.getJSON() as unknown as DocNode;
    const stem = exportStem();
    try {
      const chosen = await save({
        defaultPath: `${stem}.docx`,
        filters: [{ name: "Word document", extensions: ["docx"] }],
      });
      if (!chosen) return; // dialog cancelled
      // Windows save dialogs don't reliably append the extension.
      const path = chosen.toLowerCase().endsWith(".docx") ? chosen : `${chosen}.docx`;
      const blob = await Packer.toBlob(toDocx(doc));
      await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
    } catch (err) {
      console.error("Export failed:", err);
      setProjectWarning(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [exportStem]);

  /** Flip the theme, sync the DOM attribute, and persist the choice. DOM is
   * read (not the state value) so the side effects stay out of the setState
   * updater — StrictMode double-invokes updaters. */
  const handleToggleTheme = useCallback(() => {
    const next: Theme =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    storeTheme(next);
    setTheme(next);
  }, []);

  /** PDF export = the system print dialog. print.css hides all chrome so only
   * the editor content prints; the user picks "Microsoft Print to PDF" as the
   * destination. WebView2 supports window.print() natively (the @tauri-apps/api
   * surface has no print method — checked v2.11.0). */
  const handleExportPdf = useCallback(() => {
    try {
      window.print();
    } catch (err) {
      console.error("Print failed:", err);
      setProjectWarning(`Print failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  // Autosave: every 30s, write the project IF a path is set and something
  // changed since the last save. Interval is cleared on path change/unmount
  // (StrictMode double-mount safe).
  useEffect(() => {
    if (!projectPath) return;
    const id = window.setInterval(() => {
      if (!dirtyRef.current) return;
      // Capture the dirty generation BEFORE the write: if the user edits
      // while the save is in flight, the generation moves on and we leave
      // the dirty flag set for the next tick instead of losing the change.
      const gen = dirtyGenRef.current;
      saveProjectTo(projectPath, buildSnapshot())
        .then(async () => {
          await clearRecoveryFile();
          if (dirtyGenRef.current === gen) clearDirty();
        })
        .catch((err) => console.error("Autosave failed:", err));
    }, AUTOSAVE_MS);
    return () => window.clearInterval(id);
  }, [projectPath, buildSnapshot, clearDirty]);

  // Best-effort flush on window close. The async write races teardown —
  // Tauri usually completes it, but autosave is the real safety net.
  useEffect(() => {
    const onBeforeUnload = () => {
      const path = projectPathRef.current;
      if (path && dirtyRef.current) {
        void saveProjectTo(path, buildSnapshot()).catch(() => {});
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [buildSnapshot]);

  const handleSplitterMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      const container = splitRef.current;
      if (!container) return;

      const onMouseMove = (ev: MouseEvent) => {
        const rect = container.getBoundingClientRect();
        if (rect.width === 0) return;
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        setLeftWidth(Math.min(MAX_LEFT_PCT, Math.max(MIN_LEFT_PCT, pct)));
      };

      const onMouseUp = () => {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        document.body.classList.remove("splitting");
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
      document.body.classList.add("splitting");
    },
    [],
  );

  useEffect(() => {
    window.localStorage.setItem(PROJECT_RAIL_WIDTH_KEY, String(Math.round(projectRailWidth)));
  }, [projectRailWidth]);

  const handleProjectRailMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const row = contentRowRef.current;
    if (!row) return;

    const onMouseMove = (ev: MouseEvent) => {
      const rect = row.getBoundingClientRect();
      const width = ev.clientX - rect.left;
      setProjectRailWidth(
        Math.min(MAX_PROJECT_RAIL_WIDTH, Math.max(MIN_PROJECT_RAIL_WIDTH, width)),
      );
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      document.body.classList.remove("splitting");
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    document.body.classList.add("splitting");
  }, []);

  /** Display name of the current project (file stem without .pdfrc.json). */
  const projectName = projectPath
    ? (projectEntries.find((entry) => entry.path === projectPath)?.name ?? projectNameFromPath(projectPath))
    : null;

  // Reflect the project name in the OS window title.
  useEffect(() => {
    document.title = projectName ? `Maelstrom — ${projectName}` : "Maelstrom";
  }, [projectName]);

  return (
    <div className="app-shell">
      <TopBar
        onSendToEditor={handleSendToEditor}
        onPasteLastPlain={handlePasteLastPlain}
        onExportMarkdown={handleExportMarkdown}
        onExportHtml={handleExportHtml}
        onExportDocx={() => void handleExportDocx()}
        onExportPdf={handleExportPdf}
        onToggleRules={() => setRulesOpen((o) => !o)}
        rulesOpen={rulesOpen}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        sendToEditorDisabled={selection.length === 0}
        pasteLastPlainDisabled={plainTextBuffer.length === 0}
        sendFlash={sendFlash}
        exportDisabled={false}
        selectionCount={selection.length}
        fileName={pdf?.fileName}
        fileTooltip={
          pdf
            ? profile
              ? `body: ${profile.bodyFont} ${profile.bodySize}pt`
              : "analyzing fonts…"
            : undefined
        }
      />
      {projectWarning && (
        <div className="top-banner" role="alert">
          <span className="top-banner-text">{projectWarning}</span>
          <button
            type="button"
            className="top-banner-dismiss"
            aria-label="Dismiss warning"
            onClick={() => setProjectWarning(null)}
          >
            &times;
          </button>
        </div>
      )}
      <div className="content-row" ref={contentRowRef}>
        <ProjectSidebar
          entries={projectEntries}
          books={books.map((b) => b.name)}
          activePath={projectPath}
          draftProjectName={draftProjectName}
          width={projectRailWidth}
          onProjectNameChange={setDraftProjectName}
          projectStatus={projectPath === null ? "none" : dirty ? "unsaved" : "saved"}
          onCreateProject={handleCreateProject}
          onSelectProject={(path) => void handleSelectProject(path)}
          onRenameProject={handleRenameProjectEntry}
          onDeleteProject={handleDeleteProject}
          onReorderProjects={handleReorderProjects}
          onMoveProjectToGroup={handleMoveProjectToGroup}
          onAddChapter={(book) => void handleAddChapter(book)}
          onRenameBook={handleRenameBook}
          onDeleteBook={handleDeleteBook}
          onExportProject={(book) => void handleExportProject(book)}
          onReorderBooks={handleReorderBooks}
        />
        <div
          id="project-rail-handle"
          className="project-rail-handle"
          role="separator"
          aria-label="Resize project rail"
          aria-orientation="vertical"
          aria-valuemin={MIN_PROJECT_RAIL_WIDTH}
          aria-valuemax={MAX_PROJECT_RAIL_WIDTH}
          aria-valuenow={Math.round(projectRailWidth)}
          onMouseDown={handleProjectRailMouseDown}
        />
        <div className="split-pane" ref={splitRef}>
          <section
            id="pdf-pane"
            className={`pane${pdfDropActive ? " pdf-drop-active" : ""}`}
            style={{ width: `${leftWidth}%` }}
            onDragEnter={(event) => {
              if (Array.from(event.dataTransfer.items).some((item) => item.kind === "file")) {
                event.preventDefault();
                setPdfDropActive(true);
              }
            }}
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer.items).some((item) => item.kind === "file")) {
                event.preventDefault();
                setPdfDropActive(true);
              }
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setPdfDropActive(false);
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              setPdfDropActive(false);
              const files = Array.from(event.dataTransfer.files);
              const path = files.map(fileDropPath).find((value): value is string => Boolean(value)) ?? null;
              if (path) void handleDroppedPdfPath(path);
            }}
          >
            <div className="pdf-pane-header">
              <button id="open-pdf-btn" type="button" onClick={handleOpenPdf}>
                Open PDF
              </button>
              {pdf?.fileName && (
                <span className="pdf-pane-header-file" title={pdf.fileName}>
                  {pdf.fileName}
                </span>
              )}
            </div>
            <div className="pdf-pane-body">
              {pdf ? (
                <PdfPane
                  doc={pdf.doc}
                  onSelectionChange={setSelection}
                  clearSelectionSignal={selectionClearSignal}
                  initialPage={restorePage}
                  onPageChange={handlePageChange}
                />
              ) : (
                <p className="pane-placeholder">Open a PDF to begin</p>
              )}
            </div>
          </section>
          <div
            id="split-handle"
            className="split-handle"
            role="separator"
            aria-orientation="vertical"
            onMouseDown={handleSplitterMouseDown}
          />
          <section id="editor-pane" className="pane">
            <EditorPane
              onEditorReady={handleEditorReady}
              onInsertTable={handleOpenTableDialog}
            />
          </section>
        </div>
        {rulesOpen && <RulesPanel rules={rules} onRulesChange={handleRulesChange} />}
      </div>
      <TableInsertDialog
        open={tableDialogOpen}
        onCancel={() => setTableDialogOpen(false)}
        onInsert={handleInsertTable}
      />
    </div>
  );
}

export default App;
