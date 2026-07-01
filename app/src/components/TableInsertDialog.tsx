import { useEffect, useMemo, useRef, useState } from "react";
import { openPath } from "@tauri-apps/plugin-opener";
import { parseTableText } from "../tablePaste";
import type { TableInsertNode } from "../tablePaste";

const TABLE_OCR_PATH = "F:\\Table_OCR\\table-ocr.html";
const TABLE_OCR_FILE_URL = "file:///F:/Table_OCR/table-ocr.html";

interface TableInsertDialogProps {
  open: boolean;
  onCancel: () => void;
  onInsert: (content: TableInsertNode[]) => void;
}

function TableInsertDialog({ open, onCancel, onInsert }: TableInsertDialogProps) {
  const [text, setText] = useState("");
  const [firstRowHeader, setFirstRowHeader] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const [tableOcrMessage, setTableOcrMessage] = useState<string | null>(null);
  const [tableOcrFailed, setTableOcrFailed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const parsed = useMemo(
    () => parseTableText(text, { firstRowHeader }),
    [firstRowHeader, text],
  );

  const handleOpenTableOcr = async () => {
    setTableOcrFailed(false);
    setTableOcrMessage("Opening Table OCR...");
    try {
      await openPath(TABLE_OCR_PATH);
      setTableOcrMessage("Opened Table OCR. Use its Maelstrom button, then paste here.");
    } catch {
      const opened = window.open(TABLE_OCR_FILE_URL, "_blank", "noopener,noreferrer");
      if (opened) {
        setTableOcrMessage("Opened Table OCR in a browser tab. Use its Maelstrom button, then paste here.");
        return;
      }
      setTableOcrFailed(true);
      setTableOcrMessage(
        `Could not open Table OCR automatically. Open ${TABLE_OCR_PATH}, use its Maelstrom button, then paste here.`,
      );
    }
  };

  useEffect(() => {
    if (!open) return;
    setSubmitted(false);
    setTableOcrFailed(false);
    setTableOcrMessage(null);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  }, [open]);

  if (!open) return null;

  const handleInsert = () => {
    setSubmitted(true);
    if (!parsed) return;
    onInsert(parsed.content);
    setText("");
    setSubmitted(false);
  };

  return (
    <div className="table-dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <div
        className="table-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="table-dialog-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
      >
        <div className="table-dialog-header">
          <h2 id="table-dialog-title">Insert Table</h2>
          <button
            type="button"
            className="table-dialog-close"
            aria-label="Close"
            onClick={onCancel}
          >
            &times;
          </button>
        </div>
        <textarea
          ref={textareaRef}
          className="table-dialog-textarea"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSubmitted(false);
          }}
          spellCheck={false}
          aria-label="Table text"
          placeholder={"Name\tValue\nStrength\t10\nDexterity\t12"}
        />
        <div className="table-dialog-options">
          <label className="table-dialog-check">
            <input
              type="checkbox"
              checked={firstRowHeader}
              onChange={(e) => setFirstRowHeader(e.target.checked)}
            />
            <span>First row is header</span>
          </label>
          <button type="button" className="table-dialog-utility" onClick={handleOpenTableOcr}>
            Open Table OCR
          </button>
          <span className="table-dialog-status">
            {parsed ? `${parsed.rows} x ${parsed.cols}` : "No table"}
          </span>
        </div>
        <div className="table-dialog-hint">
          Separate columns with a <strong>Tab</strong>, a <strong>|</strong>, or
          <strong> 2+ spaces</strong>, one row per line. Lines without a
          delimiter are joined to the row above (wrapped cells).
        </div>
        {submitted && !parsed && (
          <div className="table-dialog-error" role="alert">
            Couldn’t find two columns — separate them with a Tab, a | , or 2+ spaces.
          </div>
        )}
        {tableOcrMessage && (
          <div className={`table-dialog-hint${tableOcrFailed ? " error" : ""}`}>
            {tableOcrMessage}
          </div>
        )}
        <div className="table-dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={handleInsert}>
            Insert
          </button>
        </div>
      </div>
    </div>
  );
}

export default TableInsertDialog;
