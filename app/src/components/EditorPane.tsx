import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import {
  EditorContent,
  Extension,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import type { Editor, NodeViewProps } from "@tiptap/react";
import { mergeAttributes, Node } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
// TipTap v3 consolidated the table extensions: Table, TableRow, TableHeader,
// TableCell (and the TableKit bundle) all live in @tiptap/extension-table.
// The old @tiptap/extension-table-{row,cell,header} packages still exist but
// are pure re-export shims of this package.
import { Table as BaseTable, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import Superscript from "@tiptap/extension-superscript";
import Subscript from "@tiptap/extension-subscript";
import Image from "@tiptap/extension-image";
import OutlineSidebar from "./OutlineSidebar";

const SidebarBlock = Node.create({
  name: "sidebar",
  group: "block",
  content: "block+",
  defining: true,

  parseHTML() {
    return [{ tag: 'aside[data-type="sidebar"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "aside",
      mergeAttributes(HTMLAttributes, {
        "data-type": "sidebar",
        class: "sidebar-block",
      }),
      0,
    ];
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Alt-s": () => this.editor.commands.toggleWrap(this.name),
    };
  },
});

const ReadAloudBlock = Node.create({
  name: "readAloud",
  group: "block",
  content: "block+",
  defining: true,

  parseHTML() {
    return [{ tag: 'aside[data-type="read-aloud"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "aside",
      mergeAttributes(HTMLAttributes, {
        "data-type": "read-aloud",
        class: "read-aloud-block",
      }),
      0,
    ];
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Alt-r": () => this.editor.commands.toggleWrap(this.name),
    };
  },
});

const ParagraphStyle = Extension.create({
  name: "paragraphStyle",

  addGlobalAttributes() {
    return [
      {
        types: ["paragraph"],
        attributes: {
          paragraphStyle: {
            default: null,
            parseHTML: (element: HTMLElement) =>
              element.classList.contains("indented-label-paragraph") ? "indented-label" : null,
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.paragraphStyle === "indented-label"
                ? { class: "indented-label-paragraph" }
                : {},
          },
        },
      },
    ];
  },
});

function clearActiveParagraphStyle(editor: Editor): boolean {
  const { state, view } = editor;
  const { $from } = state.selection;
  const node = $from.parent;
  if (node.type.name !== "paragraph" || node.attrs.paragraphStyle !== "indented-label" || $from.depth < 1) {
    return false;
  }

  const tr = state.tr.setNodeMarkup($from.before($from.depth), undefined, {
    ...node.attrs,
    paragraphStyle: null,
  });
  view.dispatch(tr.scrollIntoView());
  return true;
}

function insertNormalParagraphAfterActive(editor: Editor): boolean {
  const { state, view } = editor;
  const { $from } = state.selection;
  if ($from.depth < 1) return false;
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return false;

  const posAfter = $from.after($from.depth);
  try {
    let tr = state.tr.insert(posAfter, paragraph.create({ paragraphStyle: null }));
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(posAfter + 1), 1));
    view.dispatch(tr.scrollIntoView());
    view.focus();
    return true;
  } catch {
    return false;
  }
}

const ExitIndentedParagraph = Extension.create({
  name: "exitIndentedParagraph",

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state } = this.editor;
        const { $from, empty } = state.selection;
        const parent = $from.parent;
        if (!empty || parent.type.name !== "paragraph" || parent.attrs.paragraphStyle !== "indented-label") {
          return false;
        }

        if (parent.content.size === 0) {
          return clearActiveParagraphStyle(this.editor);
        }

        if ($from.parentOffset !== parent.content.size) return false;
        return insertNormalParagraphAfterActive(this.editor);
      },
    };
  },
});

type TableLayout = "auto" | "fit" | "scroll";
type TableScale = "tiny" | "compact" | "normal" | "large";

interface TableVisualAttrs {
  tableLayout: TableLayout;
  tableScale: TableScale;
}

const DEFAULT_TABLE_ATTRS: TableVisualAttrs = {
  tableLayout: "auto",
  tableScale: "normal",
};

const TABLE_SCALES: TableScale[] = ["tiny", "compact", "normal", "large"];

const ManagedTable = BaseTable.extend({
  addAttributes() {
    return {
      tableLayout: {
        default: DEFAULT_TABLE_ATTRS.tableLayout,
        parseHTML: (element: HTMLElement) =>
          normalizeTableLayout(element.getAttribute("data-maelstrom-table-layout")),
        renderHTML: (attributes: Record<string, unknown>) => {
          const layout = normalizeTableLayout(attributes.tableLayout);
          return layout === "auto" ? {} : { "data-maelstrom-table-layout": layout };
        },
      },
      tableScale: {
        default: DEFAULT_TABLE_ATTRS.tableScale,
        parseHTML: (element: HTMLElement) =>
          normalizeTableScale(element.getAttribute("data-maelstrom-table-scale")),
        renderHTML: (attributes: Record<string, unknown>) => {
          const scale = normalizeTableScale(attributes.tableScale);
          return scale === "normal" ? {} : { "data-maelstrom-table-scale": scale };
        },
      },
    };
  },
});

function normalizeTableLayout(value: unknown): TableLayout {
  return value === "fit" || value === "scroll" ? value : "auto";
}

function normalizeTableScale(value: unknown): TableScale {
  return value === "tiny" || value === "compact" || value === "large" ? value : "normal";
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

function ResizableImageView({ node, selected, updateAttributes }: NodeViewProps) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const imageWidth = normalizeImageWidth(node.attrs.imageWidth);
  const src = typeof node.attrs.src === "string" ? node.attrs.src : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const title = typeof node.attrs.title === "string" ? node.attrs.title : "";

  const startResize = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();

    const frame = frameRef.current;
    const editorRoot = frame?.closest(".ProseMirror") as HTMLElement | null;
    if (!frame || !editorRoot) return;

    const maxWidth = Math.max(120, editorRoot.clientWidth);
    const startX = event.clientX;
    const startWidth = frame.getBoundingClientRect().width;

    const onMove = (moveEvent: MouseEvent) => {
      moveEvent.preventDefault();
      const nextWidth = Math.max(80, Math.min(maxWidth, startWidth + moveEvent.clientX - startX));
      updateAttributes({ imageWidth: Math.max(10, Math.min(100, Math.round((nextWidth / maxWidth) * 100))) });
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [updateAttributes]);

  return (
    <NodeViewWrapper
      as="span"
      className={`resizable-image-node${selected ? " is-selected" : ""}`}
      style={imageWidth ? { width: `${imageWidth}%` } : undefined}
      contentEditable={false}
    >
      <span className="resizable-image-frame" ref={frameRef}>
        <img src={src} alt={alt} title={title} draggable={false} />
        {selected && (
          <>
            <button
              type="button"
              className="image-resize-reset"
              title="Reset image size"
              aria-label="Reset image size"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                updateAttributes({ imageWidth: null });
              }}
            >
              Reset
            </button>
            <button
              type="button"
              className="image-resize-handle"
              title="Drag to resize image"
              aria-label="Drag to resize image"
              onMouseDown={startResize}
            />
          </>
        )}
      </span>
    </NodeViewWrapper>
  );
}

const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...(this.parent?.() ?? {}),
      imageWidth: {
        default: null,
        parseHTML: (element: HTMLElement) =>
          normalizeImageWidth(
            element.getAttribute("data-maelstrom-image-width") ??
              element.style.width ??
              element.getAttribute("width"),
          ),
        renderHTML: (attributes: Record<string, unknown>) => {
          const imageWidth = normalizeImageWidth(attributes.imageWidth);
          return imageWidth
            ? {
                "data-maelstrom-image-width": String(imageWidth),
                style: `width: ${imageWidth}%; height: auto;`,
              }
            : {};
        },
      },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageView);
  },
});

function tableAttrsFromNode(node: { attrs?: Record<string, unknown> } | null | undefined): TableVisualAttrs {
  return {
    tableLayout: normalizeTableLayout(node?.attrs?.tableLayout),
    tableScale: normalizeTableScale(node?.attrs?.tableScale),
  };
}

function activeTableInfo(editor: Editor | null) {
  if (!editor || editor.isDestroyed) return null;
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "table") {
      return { node, pos: $from.before(depth), attrs: tableAttrsFromNode(node) };
    }
  }
  return null;
}

function activeTableElement(editor: Editor | null): HTMLTableElement | null {
  if (!editor || editor.isDestroyed) return null;
  const { from } = editor.state.selection;
  const domAtPos = editor.view.domAtPos(from).node;
  const element = domAtPos.nodeType === globalThis.Node.TEXT_NODE
    ? domAtPos.parentElement
    : domAtPos instanceof HTMLElement
      ? domAtPos
      : null;
  const table = element?.closest("table");
  return table && editor.view.dom.contains(table) ? table as HTMLTableElement : null;
}

function syncTableDomAttrs(table: HTMLTableElement | null, attrs: TableVisualAttrs) {
  if (!table) return;
  if (attrs.tableLayout === "auto") table.removeAttribute("data-maelstrom-table-layout");
  else table.setAttribute("data-maelstrom-table-layout", attrs.tableLayout);
  if (attrs.tableScale === "normal") table.removeAttribute("data-maelstrom-table-scale");
  else table.setAttribute("data-maelstrom-table-scale", attrs.tableScale);
}

function updateActiveTableAttrs(editor: Editor | null, patch: Partial<TableVisualAttrs>): boolean {
  const info = activeTableInfo(editor);
  if (!editor || !info) return false;
  const attrs = {
    ...info.node.attrs,
    ...patch,
  };
  const nextVisualAttrs = tableAttrsFromNode({ attrs });
  const tr = editor.state.tr
    .setNodeMarkup(info.pos, undefined, attrs)
    .scrollIntoView();
  editor.view.dispatch(tr);
  syncTableDomAttrs(activeTableElement(editor), nextVisualAttrs);
  return true;
}

function stepTableScale(editor: Editor | null, direction: -1 | 1) {
  const current = activeTableInfo(editor)?.attrs.tableScale ?? DEFAULT_TABLE_ATTRS.tableScale;
  const index = TABLE_SCALES.indexOf(current);
  const next = TABLE_SCALES[Math.max(0, Math.min(TABLE_SCALES.length - 1, index + direction))];
  updateActiveTableAttrs(editor, { tableScale: next });
}

function scaleForFitHeaders(table: HTMLTableElement | null): TableScale {
  const headers = Array.from(table?.querySelectorAll("th") ?? []);
  if (headers.length === 0) return "normal";
  let overflowRatio = 1;
  for (const header of headers) {
    const visibleWidth = header.getBoundingClientRect().width;
    if (visibleWidth <= 0) continue;
    const previousWhiteSpace = header.style.whiteSpace;
    header.style.whiteSpace = "nowrap";
    try {
      overflowRatio = Math.max(overflowRatio, header.scrollWidth / visibleWidth);
    } finally {
      header.style.whiteSpace = previousWhiteSpace;
    }
  }
  if (overflowRatio > 1.28) return "tiny";
  if (overflowRatio > 1.03) return "compact";
  return "normal";
}

function toggleTableLayout(editor: Editor | null, layout: Exclude<TableLayout, "auto">) {
  const current = activeTableInfo(editor)?.attrs.tableLayout ?? DEFAULT_TABLE_ATTRS.tableLayout;
  updateActiveTableAttrs(editor, { tableLayout: current === layout ? "auto" : layout });
}

function fitActiveTableToPage(editor: Editor | null) {
  const current = activeTableInfo(editor)?.attrs.tableLayout ?? DEFAULT_TABLE_ATTRS.tableLayout;
  if (current === "fit") {
    updateActiveTableAttrs(editor, { tableLayout: "auto" });
    return;
  }
  updateActiveTableAttrs(editor, { tableLayout: "fit", tableScale: "normal" });
  window.requestAnimationFrame(() => {
    const scale = scaleForFitHeaders(activeTableElement(editor));
    if (scale !== "normal") updateActiveTableAttrs(editor, { tableScale: scale });
  });
}

function exitActiveTable(editor: Editor | null): boolean {
  const info = activeTableInfo(editor);
  if (!editor || !info) return false;
  const { state, view } = editor;
  const posAfter = info.pos + info.node.nodeSize;
  let tr = state.tr;
  if (posAfter >= state.doc.content.size) {
    tr = tr.insert(posAfter, state.schema.nodes.paragraph.create());
  }
  tr = tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(posAfter, tr.doc.content.size)), 1));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

/**
 * Extension set for the recomposer editor. Exported so tests can build a
 * headless Editor with the exact schema the pane uses.
 *
 * The schema MUST accept everything src/pipeline/serialize.ts emits:
 * paragraph, heading(1-4), bulletList/orderedList > listItem > paragraph,
 * table > tableRow > tableHeader/tableCell > paragraph, and the marks
 * bold / italic / superscript / subscript. StarterKit (v3) covers the text
 * nodes, lists, bold/italic, and undo-redo; superscript/subscript are NOT in
 * StarterKit and come from their own packages.
 */
export const editorExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4] },
  }),
  ParagraphStyle,
  ExitIndentedParagraph,
  ManagedTable.configure({ resizable: true }),
  TableRow,
  TableHeader,
  TableCell,
  SidebarBlock,
  ReadAloudBlock,
  Superscript,
  Subscript,
  // allowBase64: dropped/pasted images are embedded as data URLs so the
  // document is self-contained (no external asset files to manage or lose).
  ResizableImage.configure({ inline: false, allowBase64: true }),
];

/** Insert image File(s) as data URLs at `pos` (or the cursor when pos is null).
 * Returns true if any image was handled. Shared by drop and paste. */
function insertImageFiles(
  editor: Editor | null,
  files: FileList | undefined,
  pos: number | null,
): boolean {
  const images = Array.from(files ?? []).filter((f) => f.type.startsWith("image/"));
  if (!editor || editor.isDestroyed || images.length === 0) return false;
  for (const file of images) {
    const reader = new FileReader();
    reader.onload = () => {
      if (editor.isDestroyed) return;
      const src = reader.result as string;
      const chain = editor.chain().focus();
      if (pos != null) chain.insertContentAt(pos, { type: "image", attrs: { src } });
      else chain.insertContent({ type: "image", attrs: { src } });
      chain.run();
    };
    reader.readAsDataURL(file);
  }
  return true;
}

interface EditorPaneProps {
  /**
   * Called once the TipTap editor instance exists. App stores it (in a ref)
   * so Task 17's "Send to editor" can call editor.commands.insertContent.
   * The instance is stable for the lifetime of the pane.
   */
  onEditorReady?: (editor: Editor) => void;
  /** Opens the explicit paste-table dialog; ordinary sends never auto-table. */
  onInsertTable?: () => void;
}

interface ToolbarButtonProps {
  label: string;
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

function ToolbarButton({ label, title, active, disabled, onClick }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      className={`editor-toolbar-btn${active ? " is-active" : ""}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      // onMouseDown preventDefault keeps the editor selection/focus intact
      // while still firing onClick.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

interface TableToolbarState {
  visible: boolean;
  left: number;
  top: number;
  tableLayout: TableLayout;
  tableScale: TableScale;
}

interface TableFloatingToolbarProps {
  editor: Editor | null;
  canAddRowAfter: boolean;
  canDeleteRow: boolean;
  canAddColumnAfter: boolean;
  canDeleteColumn: boolean;
  canMergeOrSplit: boolean;
  canDeleteTable: boolean;
}

function TableFloatingToolbar({
  editor,
  canAddRowAfter,
  canDeleteRow,
  canAddColumnAfter,
  canDeleteColumn,
  canMergeOrSplit,
  canDeleteTable,
}: TableFloatingToolbarProps) {
  const [toolbar, setToolbar] = useState<TableToolbarState>({
    visible: false,
    left: 0,
    top: 0,
    ...DEFAULT_TABLE_ATTRS,
  });

  const updatePosition = useCallback(() => {
    const info = activeTableInfo(editor);
    const table = activeTableElement(editor);
    if (!info || !table) {
      setToolbar((prev) => prev.visible ? { ...prev, visible: false } : prev);
      return;
    }
    const attrs = tableAttrsFromNode(info.node);
    syncTableDomAttrs(table, attrs);
    const rect = table.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 720));
    const top = rect.top > 52 ? rect.top - 42 : rect.top + 6;
    setToolbar({
      visible: true,
      left,
      top: Math.max(8, top),
      ...attrs,
    });
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const scrollParent = editor.view.dom.closest(".editor-scroll");
    editor.on("selectionUpdate", updatePosition);
    editor.on("transaction", updatePosition);
    scrollParent?.addEventListener("scroll", updatePosition, { passive: true });
    window.addEventListener("resize", updatePosition);
    updatePosition();
    return () => {
      editor.off("selectionUpdate", updatePosition);
      editor.off("transaction", updatePosition);
      scrollParent?.removeEventListener("scroll", updatePosition);
      window.removeEventListener("resize", updatePosition);
    };
  }, [editor, updatePosition]);

  const runTable = (fn: (chain: ReturnType<Editor["chain"]>) => { run: () => boolean }) => {
    if (!editor) return;
    fn(editor.chain().focus()).run();
    window.setTimeout(updatePosition, 0);
  };

  const button = (
    label: string,
    title: string,
    onClick: () => void,
    disabled = false,
    active = false,
  ) => (
    <button
      type="button"
      className={`table-floating-btn${active ? " is-active" : ""}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {label}
    </button>
  );

  if (!toolbar.visible) return null;

  return (
    <div
      className="table-floating-toolbar"
      role="toolbar"
      aria-label="Table controls"
      style={{ left: toolbar.left, top: toolbar.top }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <span className="table-floating-label">Table</span>
      {button("+Row", "Add row after", () => runTable((c) => c.addRowAfter()), !canAddRowAfter)}
      {button("-Row", "Delete current row", () => runTable((c) => c.deleteRow()), !canDeleteRow)}
      {button("+Col", "Add column after", () => runTable((c) => c.addColumnAfter()), !canAddColumnAfter)}
      {button("-Col", "Delete current column", () => runTable((c) => c.deleteColumn()), !canDeleteColumn)}
      <span className="table-floating-sep" />
      {button("A-", "Make table text smaller", () => {
        stepTableScale(editor, -1);
        updatePosition();
      }, toolbar.tableScale === "tiny")}
      {button("A+", "Make table text larger", () => {
        stepTableScale(editor, 1);
        updatePosition();
      }, toolbar.tableScale === "large")}
      {button("Fit page", "Fit table to editor width", () => {
        fitActiveTableToPage(editor);
        updatePosition();
      }, false, toolbar.tableLayout === "fit")}
      {button("Scroll", "Use natural table width with horizontal scrolling", () => {
        toggleTableLayout(editor, "scroll");
        updatePosition();
      }, false, toolbar.tableLayout === "scroll")}
      <span className="table-floating-sep" />
      {button("Split", "Merge or split selected cells", () => runTable((c) => c.mergeOrSplit()), !canMergeOrSplit)}
      {button("Exit", "Move cursor after table", () => {
        exitActiveTable(editor);
        updatePosition();
      })}
      {button("Delete", "Delete table", () => runTable((c) => c.deleteTable()), !canDeleteTable)}
    </div>
  );
}

function EditorPane({ onEditorReady, onInsertTable }: EditorPaneProps) {
  // Ref so the drop/paste handlers (created once inside useEditor) can reach the
  // editor instance, which doesn't exist yet when editorProps is defined.
  const editorRef = useRef<Editor | null>(null);
  const editor = useEditor({
    extensions: editorExtensions,
    content: "",
    editorProps: {
      // Drop an image file anywhere in the editor → embed it at the drop point.
      handleDrop: (view, event) => {
        const e = event as DragEvent;
        if (!Array.from(e.dataTransfer?.files ?? []).some((f) => f.type.startsWith("image/"))) {
          return false;
        }
        e.preventDefault();
        const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? null;
        return insertImageFiles(editorRef.current, e.dataTransfer?.files, pos);
      },
      // Paste an image from the clipboard → embed it at the cursor.
      handlePaste: (_view, event) => {
        const e = event as ClipboardEvent;
        if (!Array.from(e.clipboardData?.files ?? []).some((f) => f.type.startsWith("image/"))) {
          return false;
        }
        return insertImageFiles(editorRef.current, e.clipboardData?.files, null);
      },
    },
  });
  editorRef.current = editor;

  useEffect(() => {
    if (editor) onEditorReady?.(editor);
  }, [editor, onEditorReady]);

  // v3: useEditor no longer re-renders on every transaction
  // (shouldRerenderOnTransaction defaults to false), so toolbar active/enabled
  // state is read through useEditorState with a selector.
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      superscript: e.isActive("superscript"),
      subscript: e.isActive("subscript"),
      h1: e.isActive("heading", { level: 1 }),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      h4: e.isActive("heading", { level: 4 }),
      bulletList: e.isActive("bulletList"),
      orderedList: e.isActive("orderedList"),
      canBold: e.can().chain().toggleBold().run(),
      canItalic: e.can().chain().toggleItalic().run(),
      canSuperscript: e.can().chain().toggleSuperscript().run(),
      canSubscript: e.can().chain().toggleSubscript().run(),
      canHeading: e.can().chain().toggleHeading({ level: 1 }).run(),
      canBulletList: e.can().chain().toggleBulletList().run(),
      canOrderedList: e.can().chain().toggleOrderedList().run(),
      inTable: e.isActive("table"),
      canAddRowAfter: e.can().chain().addRowAfter().run(),
      canDeleteRow: e.can().chain().deleteRow().run(),
      canAddColumnAfter: e.can().chain().addColumnAfter().run(),
      canDeleteColumn: e.can().chain().deleteColumn().run(),
      canMergeOrSplit: e.can().chain().mergeOrSplit().run(),
      canDeleteTable: e.can().chain().deleteTable().run(),
      sidebar: e.isActive("sidebar"),
      canSidebar: e.can().chain().toggleWrap("sidebar").run(),
      readAloud: e.isActive("readAloud"),
      canReadAloud: e.can().chain().toggleWrap("readAloud").run(),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  const run = (fn: (chain: ReturnType<Editor["chain"]>) => { run: () => boolean }) => {
    fn(editor.chain().focus()).run();
  };

  return (
    <div className="editor-pane-root">
      <TableFloatingToolbar
        editor={editor}
        canAddRowAfter={s.canAddRowAfter}
        canDeleteRow={s.canDeleteRow}
        canAddColumnAfter={s.canAddColumnAfter}
        canDeleteColumn={s.canDeleteColumn}
        canMergeOrSplit={s.canMergeOrSplit}
        canDeleteTable={s.canDeleteTable}
      />
      <div className="editor-toolbar" role="toolbar" aria-label="Editor formatting">
        <ToolbarButton
          label="B"
          title="Bold"
          active={s.bold}
          disabled={!s.canBold}
          onClick={() => run((c) => c.toggleBold())}
        />
        <ToolbarButton
          label="I"
          title="Italic"
          active={s.italic}
          disabled={!s.canItalic}
          onClick={() => run((c) => c.toggleItalic())}
        />
        <ToolbarButton
          label="x²"
          title="Superscript"
          active={s.superscript}
          disabled={!s.canSuperscript}
          onClick={() => run((c) => c.toggleSuperscript())}
        />
        <ToolbarButton
          label="x₂"
          title="Subscript"
          active={s.subscript}
          disabled={!s.canSubscript}
          onClick={() => run((c) => c.toggleSubscript())}
        />
        <div className="editor-toolbar-sep" />
        <ToolbarButton
          label="H1"
          title="Heading 1"
          active={s.h1}
          disabled={!s.canHeading}
          onClick={() => run((c) => c.toggleHeading({ level: 1 }))}
        />
        <ToolbarButton
          label="H2"
          title="Heading 2"
          active={s.h2}
          disabled={!s.canHeading}
          onClick={() => run((c) => c.toggleHeading({ level: 2 }))}
        />
        <ToolbarButton
          label="H3"
          title="Heading 3"
          active={s.h3}
          disabled={!s.canHeading}
          onClick={() => run((c) => c.toggleHeading({ level: 3 }))}
        />
        <ToolbarButton
          label="H4"
          title="Heading 4"
          active={s.h4}
          disabled={!s.canHeading}
          onClick={() => run((c) => c.toggleHeading({ level: 4 }))}
        />
        <div className="editor-toolbar-sep" />
        <ToolbarButton
          label="•≡"
          title="Bullet list"
          active={s.bulletList}
          disabled={!s.canBulletList}
          onClick={() => run((c) => c.toggleBulletList())}
        />
        <ToolbarButton
          label="1≡"
          title="Ordered list"
          active={s.orderedList}
          disabled={!s.canOrderedList}
          onClick={() => run((c) => c.toggleOrderedList())}
        />
        <ToolbarButton
          label="⊞"
          title="Insert table from pasted text"
          disabled={!onInsertTable}
          onClick={() => onInsertTable?.()}
        />
        <ToolbarButton
          label="⌫"
          title="Delete current table"
          active={s.inTable}
          disabled={!s.canDeleteTable}
          onClick={() => run((c) => c.deleteTable())}
        />
        <ToolbarButton
          label="▭"
          title="Sidebar block (Ctrl+Alt+S)"
          active={s.sidebar}
          disabled={!s.canSidebar}
          onClick={() => run((c) => c.toggleWrap("sidebar"))}
        />
        <ToolbarButton
          label="RA"
          title="Read-aloud block (Ctrl+Alt+R)"
          active={s.readAloud}
          disabled={!s.canReadAloud}
          onClick={() => run((c) => c.toggleWrap("readAloud"))}
        />
        <div className="editor-toolbar-sep" />
        <ToolbarButton
          label="↶"
          title="Undo"
          disabled={!s.canUndo}
          onClick={() => run((c) => c.undo())}
        />
        <ToolbarButton
          label="↷"
          title="Redo"
          disabled={!s.canRedo}
          onClick={() => run((c) => c.redo())}
        />
      </div>
      <div className="editor-body">
        <OutlineSidebar editor={editor} />
        <div className="editor-scroll">
          <EditorContent editor={editor} className="editor-content" />
        </div>
      </div>
    </div>
  );
}

export default EditorPane;
