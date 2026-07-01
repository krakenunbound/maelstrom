import { useEffect, useRef, useState } from "react";
import { RenderingCancelledException } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { extractFragments } from "../pdf/fragments";
import type { Fragment } from "../pipeline/types";
import SelectionLayer from "./SelectionLayer";

/** Stable empty array so resets don't churn SelectionLayer's frags-change effect. */
const NO_FRAGS: Fragment[] = [];

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3.0;
const ZOOM_STEP = 0.1;
/** Horizontal breathing room inside the pane when fitting to width (px). */
const FIT_PADDING = 24;
const RESIZE_DEBOUNCE_MS = 100;

/** localStorage key for the dark-reading invert toggle (Task 24). */
const PDF_INVERT_KEY = "pdfInvert";

function readStoredInvert(): boolean {
  try {
    return window.localStorage.getItem(PDF_INVERT_KEY) === "1";
  } catch {
    return false;
  }
}

interface PdfPaneProps {
  doc: PDFDocumentProxy;
  /** Fired after a page renders and its fragments are extracted (cached per page). Task 15 consumes this. */
  onFragmentsExtracted?: (pageNo: number, frags: Fragment[]) => void;
  /** Fired (debounced) when the selected fragment set changes (text or region selection). */
  onSelectionChange?: (frags: Fragment[]) => void;
  /** Bump to clear any active text/region selection (e.g. after a successful send). */
  clearSelectionSignal?: number;
  /** Page to show when `doc` changes (1-based; clamped). Applied ONCE per doc
   * load — paging stays uncontrolled afterwards. Project restore uses this. */
  initialPage?: number;
  /** Fired whenever the displayed page changes (including the initial page
   * after a doc load). App tracks this for project save/restore. */
  onPageChange?: (pageNo: number) => void;
}

function PdfPane({
  doc,
  onFragmentsExtracted,
  onSelectionChange,
  clearSelectionSignal,
  initialPage,
  onPageChange,
}: PdfPaneProps) {
  // LAZY first-page init, not useState(1) + an effect that applies
  // initialPage afterwards. Ordering matters for project restore: with the
  // old effect approach the page-notify effect ran first with pageNo=1, so a
  // fresh mount at savedPage emitted a spurious 1 → savedPage page-change
  // pair and the freshly opened project was instantly marked dirty. Starting
  // state at the (clamped) initialPage means the only notification on mount
  // reports the page the parent already expects — no dirty mark.
  const firstPage = Math.min(doc.numPages, Math.max(1, initialPage ?? 1));
  const [pageNo, setPageNo] = useState(() => firstPage);
  const [pageInput, setPageInput] = useState(() => String(firstPage));
  const [zoom, setZoom] = useState(1); // 1 = fit-to-width baseline
  const [paneWidth, setPaneWidth] = useState(0);
  /** Effective CSS scale of the rendered page (fitScale * zoom); 0 until first render. */
  const [cssScale, setCssScale] = useState(0);
  /** Current page's fragments, for the selection layer. */
  const [pageFrags, setPageFrags] = useState<Fragment[]>(NO_FRAGS);
  /** Current page proxy — the selection layer renders pdf.js's text layer from it. */
  const [pageObj, setPageObj] = useState<PDFPageProxy | null>(null);
  /** Dark-reading aid: CSS-invert the rendered canvas (reading aid only —
   * selection layer, sends and exports are untouched). Persisted. */
  const [inverted, setInverted] = useState(readStoredInvert);

  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  /** Per-page fragment cache (y top-down). Exposed to Task 15 via onFragmentsExtracted. */
  const fragCacheRef = useRef(new Map<number, Fragment[]>());
  const extractedCbRef = useRef(onFragmentsExtracted);
  extractedCbRef.current = onFragmentsExtracted;
  const selectionCbRef = useRef(onSelectionChange);
  selectionCbRef.current = onSelectionChange;
  // Refs (not deps) so a changed initialPage/onPageChange alone never
  // re-triggers the doc-reset or page-notify effects.
  const initialPageRef = useRef(initialPage);
  initialPageRef.current = initialPage;
  const pageCbRef = useRef(onPageChange);
  pageCbRef.current = onPageChange;

  // Reset paging state when a different document is loaded (doc REPLACEMENT
  // — App keeps PdfPane mounted across loads). Starts at initialPage
  // (clamped) so opening a project restores the saved page. On first mount
  // this recomputes the same value the lazy useState init produced, so the
  // setState is a no-op and no extra page-change notification fires.
  useEffect(() => {
    const start = Math.min(doc.numPages, Math.max(1, initialPageRef.current ?? 1));
    setPageNo(start);
    setPageInput(String(start));
    setZoom(1);
    fragCacheRef.current = new Map();
  }, [doc]);

  // Report page changes upward (project persistence tracks the current page).
  useEffect(() => {
    pageCbRef.current?.(pageNo);
  }, [pageNo]);

  // Page (or doc) changed: the overlay's fragments, page proxy and any
  // selection are stale.
  useEffect(() => {
    setPageFrags(NO_FRAGS);
    setPageObj(null);
    window.getSelection()?.removeAllRanges();
    selectionCbRef.current?.([]);
  }, [doc, pageNo]);

  // Track pane width (debounced) for fit-to-width rendering.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setPaneWidth(el.clientWidth);
    let timer: number | undefined;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setPaneWidth(el.clientWidth), RESIZE_DEBOUNCE_MS);
    });
    ro.observe(el);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  // Render the current page; lazily extract + cache its fragments.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || paneWidth <= 0) return;
    let cancelled = false;

    (async () => {
      const page = await doc.getPage(pageNo);
      if (cancelled || !canvasRef.current) return;

      const base = page.getViewport({ scale: 1 });
      const fitScale = Math.max(0.1, (paneWidth - FIT_PADDING) / base.width);
      const effScale = fitScale * zoom;
      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: effScale * dpr });

      // pdfjs v6 refuses concurrent renders on one canvas (StrictMode double
      // effects, rapid nav) — cancel any in-flight task first.
      renderTaskRef.current?.cancel();
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width) / dpr}px`;
      canvas.style.height = `${Math.floor(viewport.height) / dpr}px`;

      const task = page.render({ canvas, viewport });
      renderTaskRef.current = task;
      try {
        await task.promise;
      } catch (err) {
        if (err instanceof RenderingCancelledException) return;
        throw err;
      } finally {
        if (renderTaskRef.current === task) renderTaskRef.current = null;
      }
      if (cancelled) return;
      setCssScale(effScale);

      let frags = fragCacheRef.current.get(pageNo);
      if (!frags) {
        frags = await extractFragments(page);
        fragCacheRef.current.set(pageNo, frags);
      }
      if (cancelled) return;
      setPageFrags(frags);
      setPageObj(page);
      extractedCbRef.current?.(pageNo, frags);
    })().catch((err) => {
      // A replaced/destroyed doc rejects in-flight getPage/render — not an error.
      if (cancelled) return;
      if (err instanceof Error && err.message.includes("destroyed")) return;
      console.error(`PdfPane: failed to render page ${pageNo}:`, err);
    });

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
    };
  }, [doc, pageNo, zoom, paneWidth]);

  const numPages = doc.numPages;

  const goTo = (n: number) => {
    const clamped = Math.min(numPages, Math.max(1, n));
    setPageNo(clamped);
    setPageInput(String(clamped));
  };

  const commitPageInput = () => {
    const n = Number.parseInt(pageInput, 10);
    if (Number.isFinite(n)) goTo(n);
    else setPageInput(String(pageNo));
  };

  const toggleInverted = () => {
    setInverted((v) => !v);
    // Persist from the known current value, not inside the updater
    // (StrictMode double-invokes updaters).
    try {
      window.localStorage.setItem(PDF_INVERT_KEY, inverted ? "0" : "1");
    } catch {
      // Non-fatal: the toggle still works for this session.
    }
  };

  const stepZoom = (dir: 1 | -1) =>
    setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((z + dir * ZOOM_STEP) * 10) / 10)));

  return (
    <div className="pdf-pane-root">
      <div className="pdf-toolbar">
        <button
          type="button"
          className="pdf-toolbar-btn"
          onClick={() => goTo(pageNo - 1)}
          disabled={pageNo <= 1}
          aria-label="Previous page"
        >
          &#8249;
        </button>
        <input
          className="pdf-page-input"
          type="text"
          inputMode="numeric"
          value={pageInput}
          onChange={(e) => setPageInput(e.target.value)}
          onBlur={commitPageInput}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitPageInput();
          }}
          aria-label="Page number"
        />
        <span className="pdf-page-total">/ {numPages}</span>
        <button
          type="button"
          className="pdf-toolbar-btn"
          onClick={() => goTo(pageNo + 1)}
          disabled={pageNo >= numPages}
          aria-label="Next page"
        >
          &#8250;
        </button>
        <span className="pdf-toolbar-sep" />
        <button
          type="button"
          className="pdf-toolbar-btn"
          onClick={() => stepZoom(-1)}
          disabled={zoom <= ZOOM_MIN + 1e-9}
          aria-label="Zoom out"
        >
          &minus;
        </button>
        <span className="pdf-zoom-label">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="pdf-toolbar-btn"
          onClick={() => stepZoom(1)}
          disabled={zoom >= ZOOM_MAX - 1e-9}
          aria-label="Zoom in"
        >
          +
        </button>
        <span className="pdf-toolbar-sep" />
        <button
          type="button"
          className={`pdf-toolbar-btn${inverted ? " is-active" : ""}`}
          onClick={toggleInverted}
          aria-pressed={inverted}
          aria-label="Invert PDF colors for dark reading"
          title="Invert PDF colors (dark-reading aid — display only)"
        >
          &#9680;
        </button>
      </div>
      <div className="pdf-scroll" ref={scrollRef}>
        <div className={`pdf-page-wrap${inverted ? " pdf-inverted" : ""}`}>
          <canvas className="pdf-canvas" ref={canvasRef} />
          {cssScale > 0 && (
            <SelectionLayer
              page={pageObj}
              frags={pageFrags}
              scale={cssScale}
              onSelectionChange={onSelectionChange}
              clearSignal={clearSelectionSignal}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default PdfPane;
