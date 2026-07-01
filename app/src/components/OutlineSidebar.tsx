import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { extractOutline, type OutlineEntry } from "../outline";

interface OutlineSidebarProps {
  editor: Editor;
}

/**
 * Collapsible chapter-outline rail rendered inside the editor pane, left of
 * the content column. Lists H1s (chapters, bold) and H2s (sections,
 * indented); clicking an entry moves the selection into that heading and
 * scrolls it into view.
 *
 * Refresh strategy: the v3 useEditor no longer re-renders on every
 * transaction, so the rail keeps its own `editor.on("transaction")`
 * subscription, debounced ~300ms so fast typing doesn't re-extract the outline
 * per keystroke. This deliberately listens to transaction, not update: project
 * restores call setContent(..., { emitUpdate: false }) so they do not mark the
 * project dirty, but the outline still has to refresh for the newly opened
 * book/chapter. The effect re-syncs on mount and tears down both the handler
 * and any pending timer, so StrictMode's double-invoke is harmless.
 */
function OutlineSidebar({ editor }: OutlineSidebarProps) {
  const [collapsed, setCollapsed] = useState(false); // session-only
  const [entries, setEntries] = useState<OutlineEntry[]>(() =>
    extractOutline(editor.state.doc),
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handler = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        setEntries(extractOutline(editor.state.doc));
      }, 300);
    };
    editor.on("transaction", handler);
    // Catch anything that changed between render and effect (or while the
    // StrictMode throwaway mount was torn down).
    setEntries(extractOutline(editor.state.doc));
    return () => {
      editor.off("transaction", handler);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [editor]);

  const goTo = (entry: OutlineEntry) => {
    editor.chain().focus().setTextSelection(entry.pos).scrollIntoView().run();
  };

  const toggleTitle = collapsed ? "Expand chapter outline" : "Collapse chapter outline";

  return (
    <div className={`outline-rail${collapsed ? " is-collapsed" : ""}`}>
      <button
        type="button"
        className="outline-toggle"
        title={toggleTitle}
        aria-label={toggleTitle}
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((c) => !c)}
      >
        {collapsed ? "»" : "«"}
      </button>
      {!collapsed && (
        <nav className="outline-list" aria-label="Chapter outline">
          {entries.length === 0 ? (
            <p className="outline-empty">No chapters yet — insert a Heading 1</p>
          ) : (
            entries.map((entry, i) => (
              <button
                key={`${entry.pos}-${i}`}
                type="button"
                className={`outline-entry outline-entry-h${entry.level}`}
                title={entry.title}
                onClick={() => goTo(entry)}
              >
                {entry.title}
              </button>
            ))
          )}
        </nav>
      )}
    </div>
  );
}

export default OutlineSidebar;
