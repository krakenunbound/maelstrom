import { useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { PDFPageProxy } from "pdfjs-dist";
import "pdfjs-dist/web/pdf_viewer.css";
import type { Fragment } from "../pipeline/types";
import { fragmentsInRegionRect } from "../pdf/selection";
import { fragmentsForRects } from "../pdf/selection";
import type { Rect } from "../pdf/selection";

/** TextLayerBuilder instance type, without statically importing the heavy
 * viewer module (it's dynamically imported at runtime, see the render effect). */
type TextLayerBuilder = InstanceType<
  typeof import("pdfjs-dist/web/pdf_viewer.mjs")["TextLayerBuilder"]
>;

/** Debounce for document selectionchange → onSelectionChange. */
const SELECTION_DEBOUNCE_MS = 100;

const EMPTY_SET: ReadonlySet<Fragment> = new Set();

interface DragState {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Map the current window selection to fragments by GEOMETRY. Collects the
 * selection's client rectangles that touch the text layer and hands them to the
 * pure fragmentsForRects helper. Returns [] when the selection is collapsed or
 * doesn't touch the layer.
 */
export function getSelectedFragments(
  container: HTMLElement,
  frags: Fragment[],
  scale: number,
): Fragment[] {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return [];
  const selRects: Rect[] = [];
  let touches = false;
  for (let r = 0; r < sel.rangeCount; r++) {
    const range = sel.getRangeAt(r);
    if (!range.intersectsNode(container)) continue;
    touches = true;
    for (const rc of range.getClientRects()) {
      selRects.push({ left: rc.left, top: rc.top, right: rc.right, bottom: rc.bottom });
    }
  }
  if (!touches) return [];
  const cr = container.getBoundingClientRect();
  return fragmentsForRects(frags, selRects, { left: cr.left, top: cr.top }, scale);
}

/**
 * Scope the document-level Esc handler: only act when the event originates
 * inside the PDF pane, or the current window selection is non-collapsed and
 * anchored/focused inside the selection layer. Pure so it's unit-testable
 * without a DOM (parameters are structural subsets of EventTarget/Selection).
 */
export function shouldHandleEscape(
  target: EventTarget | null,
  selection: Pick<Selection, "isCollapsed" | "anchorNode" | "focusNode"> | null,
  container: Pick<Element, "contains"> | null,
): boolean {
  const el = target as Element | null;
  if (typeof el?.closest === "function" && el.closest("#pdf-pane")) return true;
  if (!selection || selection.isCollapsed || !container) return false;
  return container.contains(selection.anchorNode) || container.contains(selection.focusNode);
}

interface SelectionLayerProps {
  /** Current page proxy — the text layer is rendered from its text content. */
  page: PDFPageProxy | null;
  /** Current page's fragments in scale-1 PDF points (y = baseline, top-down). */
  frags: Fragment[];
  /** Effective CSS scale of the page (fitScale * zoom), CSS px per PDF point. */
  scale: number;
  /** Fired (debounced) whenever the selected fragment set changes. */
  onSelectionChange?: (frags: Fragment[]) => void;
  /** Increment to programmatically clear the selection (App bumps this after a
   * successful send-to-editor as visual feedback). */
  clearSignal?: number;
}

/**
 * Smooth PDF text selection via pdf.js's own TextLayerBuilder — the exact
 * component the pdf.js web viewer (and Chrome's PDF viewer) uses. It renders one
 * transparent, correctly-positioned span per text run AND wires up the
 * `endOfContent` selection-smoothing trick that makes dragging continuous (the
 * bare TextLayer class omits this, which caused the jitter). The selection is
 * mapped back to fragments by geometry so the recompose pipeline still gets the
 * font metadata it needs. Esc clears.
 */
function SelectionLayer({ page, frags, scale, onSelectionChange, clearSignal = 0 }: SelectionLayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const textLayerHostRef = useRef<HTMLDivElement>(null);
  // Refs so document-level listeners (mounted once) always see fresh values.
  const cbRef = useRef(onSelectionChange);
  cbRef.current = onSelectionChange;
  const fragsRef = useRef(frags);
  fragsRef.current = frags;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  /** Active TextLayerBuilder, so a re-render can cancel the previous one. */
  const builderRef = useRef<TextLayerBuilder | null>(null);
  /** True while region selection owns the selected fragments. */
  const regionActiveRef = useRef(false);
  /** Avoid re-emitting [] on every stray selectionchange. */
  const lastEmptyRef = useRef(true);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [regionSel, setRegionSel] = useState<ReadonlySet<Fragment>>(EMPTY_SET);
  const dragAbortRef = useRef<AbortController | null>(null);

  const emit = (sel: Fragment[]) => {
    if (sel.length === 0 && lastEmptyRef.current) return;
    lastEmptyRef.current = sel.length === 0;
    cbRef.current?.(sel);
  };
  const emitRef = useRef(emit);
  emitRef.current = emit;

  useEffect(
    () => () => {
      dragAbortRef.current?.abort();
      dragAbortRef.current = null;
    },
    [],
  );

  // Render (or re-render) the pdf.js text layer whenever the page or scale
  // changes. The viewer module is dynamically imported so the heavy bundle is
  // code-split and never evaluated in the (DOM-less) unit tests.
  useEffect(() => {
    const host = textLayerHostRef.current;
    if (!host || !page || scale <= 0) return;
    let cancelled = false;
    builderRef.current?.cancel();
    builderRef.current = null;
    void (async () => {
      const { TextLayerBuilder } = await import("pdfjs-dist/web/pdf_viewer.mjs");
      if (cancelled || textLayerHostRef.current !== host) return;
      const builder = new TextLayerBuilder({ pdfPage: page });
      builderRef.current = builder;
      // pdf-text-layer marks it for our visible-selection CSS override; the
      // scale vars drive pdf.js v6 span sizing (both names, across versions).
      builder.div.classList.add("pdf-text-layer");
      builder.div.style.setProperty("--scale-factor", String(scale));
      builder.div.style.setProperty("--total-scale-factor", String(scale));
      host.replaceChildren(builder.div);
      try {
        await builder.render({ viewport: page.getViewport({ scale }) });
      } catch {
        /* cancelled by a newer render or unmount — not an error */
      }
    })();
    return () => {
      cancelled = true;
      builderRef.current?.cancel();
      builderRef.current = null;
    };
  }, [page, scale]);

  // Programmatic clear (clearSignal bumped, e.g. after a successful send).
  useEffect(() => {
    if (clearSignal === 0) return; // initial mount, nothing to clear
    window.getSelection()?.removeAllRanges();
    regionActiveRef.current = false;
    setRegionSel((prev) => (prev.size > 0 ? EMPTY_SET : prev));
    emitRef.current([]);
  }, [clearSignal]);

  // Page changed (new frags array): any region selection is stale.
  useEffect(() => {
    regionActiveRef.current = false;
    setRegionSel((prev) => (prev.size > 0 ? EMPTY_SET : prev));
  }, [frags]);

  // Native text selection → fragments (debounced).
  useEffect(() => {
    let timer: number | undefined;
    const onSelChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const container = containerRef.current;
        if (!container) return;
        const picked = getSelectedFragments(container, fragsRef.current, scaleRef.current);
        if (picked.length > 0) {
          regionActiveRef.current = false;
          setRegionSel((prev) => (prev.size > 0 ? EMPTY_SET : prev));
          emitRef.current(picked);
        } else if (!regionActiveRef.current) {
          emitRef.current([]);
        }
      }, SELECTION_DEBOUNCE_MS);
    };
    document.addEventListener("selectionchange", onSelChange);
    return () => {
      document.removeEventListener("selectionchange", onSelChange);
      window.clearTimeout(timer);
    };
  }, []);

  // Esc clears the selection — but only when it concerns us: an event from
  // inside the PDF pane, or a window selection touching this layer. Esc
  // elsewhere (e.g. the editor pane) is left alone.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const dragging = dragAbortRef.current !== null;
      if (!dragging && !shouldHandleEscape(e.target, window.getSelection(), containerRef.current)) return;
      dragAbortRef.current?.abort();
      dragAbortRef.current = null;
      setDrag(null);
      window.getSelection()?.removeAllRanges();
      regionActiveRef.current = false;
      setRegionSel((prev) => (prev.size > 0 ? EMPTY_SET : prev));
      emitRef.current([]);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!e.altKey || e.button !== 0) return;
    const container = containerRef.current;
    if (!container) return;
    e.preventDefault();
    const bounds = container.getBoundingClientRect();
    const x0 = e.clientX - bounds.left;
    const y0 = e.clientY - bounds.top;
    setDrag({ x0, y0, x1: x0, y1: y0 });

    dragAbortRef.current?.abort();
    const ac = new AbortController();
    dragAbortRef.current = ac;

    const onMove = (ev: MouseEvent) => {
      setDrag({ x0, y0, x1: ev.clientX - bounds.left, y1: ev.clientY - bounds.top });
    };
    const onUp = (ev: MouseEvent) => {
      ac.abort();
      if (dragAbortRef.current === ac) dragAbortRef.current = null;
      setDrag(null);
      const upBounds = container.getBoundingClientRect();
      const x1 = ev.clientX - upBounds.left;
      const y1 = ev.clientY - upBounds.top;
      const cssRect: Rect = {
        left: Math.min(x0, x1),
        top: Math.min(y0, y1),
        right: Math.max(x0, x1),
        bottom: Math.max(y0, y1),
      };
      const picked = fragmentsInRegionRect(fragsRef.current, cssRect, scaleRef.current);
      window.getSelection()?.removeAllRanges();
      regionActiveRef.current = true;
      setRegionSel(picked.length > 0 ? new Set(picked) : EMPTY_SET);
      emitRef.current(picked);
    };
    window.addEventListener("mousemove", onMove, { signal: ac.signal });
    window.addEventListener("mouseup", onUp, { signal: ac.signal });
  };

  return (
    <div
      ref={containerRef}
      className={drag ? "pdf-text-host dragging" : "pdf-text-host"}
      onMouseDown={handleMouseDown}
    >
      <div className="region-overlay" aria-hidden="true">
        {[...regionSel].map((f, i) => (
          <div
            key={i}
            className="selection-frag region-selected"
            style={{
              left: f.x * scale,
              top: (f.y - f.height) * scale,
              width: f.width * scale,
              height: f.height * scale,
            }}
          />
        ))}
        {drag && (
          <div
            className="region-rect"
            style={{
              left: Math.min(drag.x0, drag.x1),
              top: Math.min(drag.y0, drag.y1),
              width: Math.abs(drag.x1 - drag.x0),
              height: Math.abs(drag.y1 - drag.y0),
            }}
          />
        )}
      </div>
      <div ref={textLayerHostRef} className="pdf-js-text-layer-host" />
    </div>
  );
}

export default SelectionLayer;
