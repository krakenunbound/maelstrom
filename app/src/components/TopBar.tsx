import { useEffect, useRef, useState } from "react";

/** Save-state of the current project, rendered as the tiny status dot. */
export type ProjectStatus = "none" | "saved" | "unsaved";

interface TopBarProps {
  onSendToEditor?: () => void;
  /** Insert the most recent send's plain text (fallback ring buffer). */
  onPasteLastPlain?: () => void;
  onExportMarkdown?: () => void;
  onExportHtml?: () => void;
  onExportDocx?: () => void;
  /** Opens the system print dialog (print.css strips the app chrome). */
  onExportPdf?: () => void;
  onToggleRules?: () => void;
  rulesOpen?: boolean;
  /** Current UI theme; drives the sun/moon toggle glyph. */
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
  sendToEditorDisabled?: boolean;
  /** Disabled until at least one send has populated the plain-text buffer. */
  pasteLastPlainDisabled?: boolean;
  /** Briefly true after a successful send — accent-outline flash on the button. */
  sendFlash?: boolean;
  exportDisabled?: boolean;
  /** Number of currently selected fragments; shown next to "Send to editor". */
  selectionCount?: number;
  fileName?: string;
  fileTooltip?: string;
}

function TopBar({
  onSendToEditor,
  onPasteLastPlain,
  onExportMarkdown,
  onExportHtml,
  onExportDocx,
  onExportPdf,
  onToggleRules,
  rulesOpen = false,
  theme = "light",
  onToggleTheme,
  sendToEditorDisabled = true,
  pasteLastPlainDisabled = true,
  sendFlash = false,
  exportDisabled = true,
  selectionCount = 0,
  fileName,
  fileTooltip,
}: TopBarProps) {
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  // Same outside-click close for the Export menu.
  useEffect(() => {
    if (!exportMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [exportMenuOpen]);

  /** Same, for the Export menu. */
  const pickExport = (action?: () => void) => () => {
    setExportMenuOpen(false);
    action?.();
  };

  return (
    <header className="top-bar">
      <h1 className="app-title">Maelstrom</h1>
      {fileName && (
        <span className="top-bar-file" title={fileTooltip}>
          {fileName}
        </span>
      )}
      <div className="top-bar-actions">
        {selectionCount > 0 && (
          <span className="top-bar-selection-count">
            {selectionCount} fragment{selectionCount === 1 ? "" : "s"}
          </span>
        )}
        <button
          id="send-to-editor-btn"
          type="button"
          className={sendFlash ? "send-flash" : undefined}
          title="Send selection to editor (Ctrl+Shift+V)"
          disabled={sendToEditorDisabled}
          onClick={onSendToEditor}
        >
          Send to editor &rarr;
        </button>
        <button
          id="paste-plain-btn"
          type="button"
          className="top-bar-btn-small"
          title="Insert the last send again as unformatted paragraphs"
          disabled={pasteLastPlainDisabled}
          onClick={onPasteLastPlain}
        >
          Paste last as plain text
        </button>
        <button
          id="rules-btn"
          type="button"
          className={rulesOpen ? "is-active" : undefined}
          title="Show or hide the recompose rules panel"
          aria-pressed={rulesOpen}
          onClick={onToggleRules}
        >
          Rules
        </button>
        <div className="project-menu" ref={exportMenuRef}>
          <button
            id="export-btn"
            type="button"
            aria-haspopup="menu"
            aria-expanded={exportMenuOpen}
            disabled={exportDisabled}
            onClick={() => setExportMenuOpen((o) => !o)}
          >
            Export &#9662;
          </button>
          {exportMenuOpen && (
            <div className="project-menu-list" role="menu">
              <button type="button" role="menuitem" onClick={pickExport(onExportMarkdown)}>
                Markdown (.md)
              </button>
              <button type="button" role="menuitem" onClick={pickExport(onExportHtml)}>
                HTML (.html)
              </button>
              <button type="button" role="menuitem" onClick={pickExport(onExportDocx)}>
                Word (.docx)
              </button>
              <button
                type="button"
                role="menuitem"
                title="Opens the system print dialog — choose 'Microsoft Print to PDF'"
                onClick={pickExport(onExportPdf)}
              >
                PDF (print&hellip;)
              </button>
            </div>
          )}
        </div>
        <button
          id="theme-toggle-btn"
          type="button"
          className="top-bar-btn-small"
          title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          onClick={onToggleTheme}
        >
          {theme === "dark" ? "☀" : "☾"}
        </button>
      </div>
    </header>
  );
}

export default TopBar;
