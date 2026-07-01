// Pure geometry helpers for region selection over the PDF page (Task 15).
// Kept DOM-free so they are unit-testable; the DOM-coupled parts
// (window.getSelection, span layout) live in components/SelectionLayer.tsx.
import type { Fragment } from "../pipeline/types";

/** Axis-aligned rectangle. Units depend on context (PDF points or CSS px). */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Bounding box of a fragment in scale-1 PDF points.
 * Fragment y is the BASELINE (top-down), so the box spans (y - height)..y.
 */
export function fragmentBbox(f: Fragment): Rect {
  return {
    left: f.x,
    top: f.y - f.height,
    right: f.x + f.width,
    bottom: f.y,
  };
}

/** True when the rects overlap. Touching edges count as intersecting. */
export function rectIntersects(a: Rect, b: Rect): boolean {
  return a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
}

/**
 * Fragments whose bbox intersects a rectangle given in CSS pixels.
 * `scale` is CSS px per PDF point (fitScale * zoom); page coords = CSS / scale.
 */
export function fragmentsInRect(frags: Fragment[], cssRect: Rect, scale: number): Fragment[] {
  if (scale <= 0) return [];
  const pageRect: Rect = {
    left: cssRect.left / scale,
    top: cssRect.top / scale,
    right: cssRect.right / scale,
    bottom: cssRect.bottom / scale,
  };
  return frags.filter((f) => rectIntersects(fragmentBbox(f), pageRect));
}

/**
 * Region selection is a user-drawn visual box, not a text-caret selection.
 * Give its top edge a small PDF-point tolerance so a drag that starts on or
 * just below a large heading still captures the heading/first line. This is
 * intentionally separate from fragmentsInRect so exact geometry tests and any
 * future precise selection paths keep their old behavior.
 */
export function fragmentsInRegionRect(
  frags: Fragment[],
  cssRect: Rect,
  scale: number,
  topPadPts = 42,
): Fragment[] {
  if (scale <= 0) return [];
  return fragmentsInRect(
    frags,
    {
      ...cssRect,
      top: cssRect.top - topPadPts * scale,
    },
    scale,
  );
}

/**
 * Map a live text-layer selection to fragments by GEOMETRY. `selRects` are the
 * selection's client rectangles (one per visual line, from Range.getClientRects),
 * `containerRect` is the text layer's bounding box — both in viewport CSS px.
 * `scale` is CSS px per PDF point. A fragment is selected when its bounding box
 * overlaps any selection rect. Returns fragments in their original (reading)
 * order, which the pipeline needs.
 */
export function fragmentsForRects(
  frags: Fragment[],
  selRects: Rect[],
  containerRect: Pick<Rect, "left" | "top">,
  scale: number,
): Fragment[] {
  if (scale <= 0 || selRects.length === 0) return [];
  return frags.filter((f) => {
    const box = fragmentBbox(f);
    const cssBox: Rect = {
      left: containerRect.left + box.left * scale,
      top: containerRect.top + box.top * scale,
      right: containerRect.left + box.right * scale,
      bottom: containerRect.top + box.bottom * scale,
    };
    return selRects.some((r) => rectIntersects(cssBox, r));
  });
}
