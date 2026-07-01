import { useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { effectiveProjectGroup, projectLabelWithinGroup, type ProjectListEntry } from "../project";
import type { ProjectStatus } from "./TopBar";

const COLLAPSED_GROUPS_KEY = "maelstrom.collapsedProjectGroups.v1";

function loadCollapsedGroups(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = JSON.parse(window.localStorage.getItem(COLLAPSED_GROUPS_KEY) ?? "[]");
    return Array.isArray(raw) ? new Set(raw.filter((g): g is string => typeof g === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function saveCollapsedGroups(groups: Set<string>): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...groups]));
}

interface ProjectGroup {
  name: string;
  entries: ProjectListEntry[];
}

/** Build the book groups in the books-list order, attaching each book's
 * chapters. Books with no chapters still appear (the container model). Any
 * chapter group not present in the books list is appended (safety net). */
function orderedGroups(bookNames: string[], entries: ProjectListEntry[]): ProjectGroup[] {
  const byName = new Map<string, ProjectListEntry[]>();
  for (const entry of entries) {
    const name = effectiveProjectGroup(entry);
    (byName.get(name) ?? byName.set(name, []).get(name)!).push(entry);
  }
  const groups: ProjectGroup[] = [];
  const seen = new Set<string>();
  for (const name of bookNames) {
    groups.push({ name, entries: byName.get(name) ?? [] });
    seen.add(name);
  }
  for (const [name, es] of byName) if (!seen.has(name)) groups.push({ name, entries: es });
  return groups;
}

type Pos = "before" | "after";
type Hit =
  | { kind: "chapter"; path: string; group: string; pos: Pos }
  | { kind: "book"; name: string; pos: Pos }
  | { kind: null };

/** What sidebar row/header is under the pointer. Uses data attributes + hit
 * testing so reordering works with POINTER events — Tauri's OS-level drag-drop
 * (needed for PDF/image file drops) intercepts HTML5 drag-drop, which is why
 * native dragging never dropped. */
function hitTest(x: number, y: number): Hit {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const chap = el?.closest("[data-chapter-path]") as HTMLElement | null;
  if (chap) {
    const r = chap.getBoundingClientRect();
    return {
      kind: "chapter",
      path: chap.dataset.chapterPath ?? "",
      group: chap.dataset.chapterGroup ?? "",
      pos: y > r.top + r.height / 2 ? "after" : "before",
    };
  }
  const book = el?.closest("[data-book-name]") as HTMLElement | null;
  if (book) {
    const r = book.getBoundingClientRect();
    return { kind: "book", name: book.dataset.bookName ?? "", pos: y > r.top + r.height / 2 ? "after" : "before" };
  }
  return { kind: null };
}

function runPointerDrag(onMove: (e: PointerEvent) => void, onUp: (e: PointerEvent) => void): void {
  const move = (e: PointerEvent) => onMove(e);
  const up = (e: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    onUp(e);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

interface ProjectSidebarProps {
  entries: ProjectListEntry[];
  /** Ordered book names (the top-level containers). Empty books still show. */
  books: string[];
  activePath?: string | null;
  draftProjectName: string;
  width: number;
  onProjectNameChange?: (name: string) => void;
  projectStatus?: ProjectStatus;
  onCreateProject?: () => void;
  onSelectProject?: (path: string) => void;
  onRenameProject?: (path: string, currentName: string) => void;
  onDeleteProject?: (path: string, currentName: string) => void;
  onReorderProjects?: (draggedPath: string, targetPath: string, position: Pos) => void;
  onMoveProjectToGroup?: (path: string, group: string) => void;
  onAddChapter?: (book: string) => void;
  onRenameBook?: (book: string) => void;
  onDeleteBook?: (book: string) => void;
  onExportProject?: (book: string) => void;
  onReorderBooks?: (draggedBook: string, targetBook: string, position: Pos) => void;
}

function ProjectSidebar({
  entries,
  books,
  activePath,
  draftProjectName,
  width,
  onProjectNameChange,
  projectStatus = "none",
  onCreateProject,
  onSelectProject,
  onRenameProject,
  onDeleteProject,
  onReorderProjects,
  onMoveProjectToGroup,
  onAddChapter,
  onRenameBook,
  onDeleteBook,
  onExportProject,
  onReorderBooks,
}: ProjectSidebarProps) {
  const [draggedPath, setDraggedPath] = useState<string | null>(null);
  const [draggedBook, setDraggedBook] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ path: string; pos: Pos } | null>(null);
  const [dropBook, setDropBook] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsedGroups);
  const dotTitle =
    projectStatus === "none"
      ? "No project open"
      : projectStatus === "saved"
        ? "All changes saved"
        : "Unsaved changes";

  const toggleGroup = (name: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      saveCollapsedGroups(next);
      return next;
    });
  };

  // Pointer-drag a chapter: reorder within its book, or drop onto another
  // book (row or header) to re-file it.
  const startChapterDrag = (entry: ProjectListEntry) => (e: ReactPointerEvent) => {
    if (!onReorderProjects && !onMoveProjectToGroup) return;
    e.preventDefault();
    const group = effectiveProjectGroup(entry);
    setDraggedPath(entry.path);
    runPointerDrag(
      (ev) => {
        const t = hitTest(ev.clientX, ev.clientY);
        if (t.kind === "chapter" && t.group === group && t.path !== entry.path) {
          setDropTarget({ path: t.path, pos: t.pos });
          setDropBook(null);
        } else if (t.kind === "chapter" && t.group !== group) {
          setDropTarget(null);
          setDropBook(t.group);
        } else if (t.kind === "book" && t.name !== group) {
          setDropTarget(null);
          setDropBook(t.name);
        } else {
          setDropTarget(null);
          setDropBook(null);
        }
      },
      (ev) => {
        const t = hitTest(ev.clientX, ev.clientY);
        setDraggedPath(null);
        setDropTarget(null);
        setDropBook(null);
        if (t.kind === "chapter" && t.path !== entry.path) {
          if (t.group === group) onReorderProjects?.(entry.path, t.path, t.pos);
          else onMoveProjectToGroup?.(entry.path, t.group);
        } else if (t.kind === "book" && t.name !== group) {
          onMoveProjectToGroup?.(entry.path, t.name);
        }
      },
    );
  };

  const startBookDrag = (name: string) => (e: ReactPointerEvent) => {
    if (!onReorderBooks) return;
    e.preventDefault();
    setDraggedBook(name);
    runPointerDrag(
      (ev) => {
        const t = hitTest(ev.clientX, ev.clientY);
        setDropBook(t.kind === "book" && t.name !== name ? t.name : null);
      },
      (ev) => {
        const t = hitTest(ev.clientX, ev.clientY);
        setDraggedBook(null);
        setDropBook(null);
        if (t.kind === "book" && t.name !== name) onReorderBooks?.(name, t.name, t.pos);
      },
    );
  };

  const renderRow = (entry: ProjectListEntry, label: string) => {
    const active = entry.path === activePath;
    const dragging = entry.path === draggedPath;
    const group = effectiveProjectGroup(entry);
    const drop = dropTarget?.path === entry.path ? ` drop-${dropTarget.pos}` : "";
    return (
      <div
        key={entry.path}
        className={`project-sidebar-row in-group${active ? " is-active" : ""}${dragging ? " is-dragging" : ""}${drop}`}
        role="listitem"
        data-chapter-path={entry.path}
        data-chapter-group={group}
      >
        {onReorderProjects && (
          <span
            className="project-sidebar-row-grip"
            onPointerDown={startChapterDrag(entry)}
            title="Drag to reorder"
            aria-hidden="true"
          >
            ⠿
          </span>
        )}
        <button
          type="button"
          className="project-sidebar-row-main"
          title={entry.name}
          aria-current={active ? "page" : undefined}
          onClick={() => onSelectProject?.(entry.path)}
        >
          <span
            className={`save-dot ${active ? `save-dot-${projectStatus}` : "save-dot-none"}`}
            title={active ? dotTitle : "Project"}
          />
          <span className="project-sidebar-row-name">{label}</span>
        </button>
        <button
          type="button"
          className="project-sidebar-row-action"
          title="Rename this chapter"
          aria-label={`Rename ${entry.name}`}
          onClick={() => onRenameProject?.(entry.path, entry.name)}
        >
          Rename
        </button>
        <button
          type="button"
          className="project-sidebar-row-action"
          title="Delete this chapter"
          aria-label={`Delete ${entry.name}`}
          onClick={() => onDeleteProject?.(entry.path, entry.name)}
        >
          Delete
        </button>
      </div>
    );
  };

  return (
    <aside className="project-sidebar" aria-label="Books" style={{ flexBasis: `${width}px` }}>
      <div className="project-sidebar-header">
        <span className="project-sidebar-title">Books</span>
      </div>
      <button
        id="create-project-btn"
        type="button"
        className="project-sidebar-primary"
        onClick={onCreateProject}
      >
        New Book
      </button>
      <input
        type="text"
        className="project-sidebar-draft"
        title="Name for the new book"
        aria-label="New book name"
        placeholder="New book name"
        value={draftProjectName}
        onChange={(e) => onProjectNameChange?.(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onCreateProject?.();
        }}
      />
      <div className="project-sidebar-list" role="list" aria-label="Books">
        {books.length === 0 && entries.length === 0 ? (
          <div className="project-sidebar-empty">No books yet</div>
        ) : (
          orderedGroups(books, entries).map((group) => {
            const isCollapsed = collapsed.has(group.name);
            const hasActive = group.entries.some((e) => e.path === activePath);
            const isDropTarget = dropBook === group.name;
            return (
              <div className="project-group" key={`group:${group.name}`}>
                <div
                  className={`project-group-header-row${isDropTarget ? " is-drop-target" : ""}${draggedBook === group.name ? " is-dragging" : ""}`}
                  data-book-name={group.name}
                >
                  {onReorderBooks && (
                    <span
                      className="project-group-grip"
                      onPointerDown={startBookDrag(group.name)}
                      title="Drag to reorder books"
                      aria-hidden="true"
                    >
                      ⠿
                    </span>
                  )}
                  <button
                    type="button"
                    className={`project-group-header${hasActive ? " has-active" : ""}`}
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleGroup(group.name)}
                    title={isCollapsed ? "Expand" : "Collapse"}
                  >
                    <span className="project-group-caret" aria-hidden="true">{isCollapsed ? "▸" : "▾"}</span>
                    <span className="project-group-name">{group.name}</span>
                    <span className="project-group-count">{group.entries.length}</span>
                  </button>
                  <button
                    type="button"
                    className="project-group-action is-add"
                    title="Add a chapter to this book"
                    aria-label={`Add chapter to ${group.name}`}
                    onClick={() => onAddChapter?.(group.name)}
                  >
                    + Chapter
                  </button>
                  <button
                    type="button"
                    className="project-group-action"
                    title="Export this whole book (all chapters) to a folder + zip"
                    aria-label={`Export book ${group.name}`}
                    onClick={() => onExportProject?.(group.name)}
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    className="project-group-action"
                    title="Rename this book"
                    aria-label={`Rename book ${group.name}`}
                    onClick={() => onRenameBook?.(group.name)}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="project-group-action"
                    title="Delete this book (must be empty)"
                    aria-label={`Delete book ${group.name}`}
                    onClick={() => onDeleteBook?.(group.name)}
                  >
                    Delete
                  </button>
                </div>
                {!isCollapsed && group.entries.length === 0 && (
                  <div className="project-group-empty">No chapters yet</div>
                )}
                {!isCollapsed &&
                  group.entries.map((entry) =>
                    renderRow(entry, projectLabelWithinGroup(entry.name, group.name)),
                  )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

export default ProjectSidebar;
