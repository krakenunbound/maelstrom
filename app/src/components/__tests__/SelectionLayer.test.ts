import { describe, it, expect, vi } from "vitest";

// SelectionLayer now imports pdf.js's TextLayer, which references DOMMatrix at
// module-evaluation time; this node-env test has none. vi.hoisted runs before
// the import below so the stub is in place when pdf.js loads. shouldHandleEscape
// itself is pure DOM-free logic — the stub only satisfies the transitive load.
vi.hoisted(() => {
  (globalThis as Record<string, unknown>).DOMMatrix ??= class DOMMatrix {};
});

import { shouldHandleEscape } from "../SelectionLayer";

/** Minimal structural stand-ins (tests run in node, no DOM). */
const inPane = { closest: (sel: string) => (sel === "#pdf-pane" ? {} : null) } as unknown as Element;
const outsidePane = { closest: () => null } as unknown as Element;

const node = (insideLayer: boolean) => ({ insideLayer }) as unknown as Node;
const layer = {
  contains: (n: Node | null) => Boolean(n && (n as unknown as { insideLayer: boolean }).insideLayer),
} as unknown as Element;

const selection = (over: Partial<Pick<Selection, "isCollapsed" | "anchorNode" | "focusNode">> = {}) =>
  ({ isCollapsed: true, anchorNode: null, focusNode: null, ...over }) as Selection;

describe("shouldHandleEscape", () => {
  it("handles Esc originating inside the PDF pane", () => {
    expect(shouldHandleEscape(inPane, selection(), layer)).toBe(true);
  });

  it("handles Esc from elsewhere when a non-collapsed selection touches the layer", () => {
    const sel = selection({ isCollapsed: false, anchorNode: node(true) });
    expect(shouldHandleEscape(outsidePane, sel, layer)).toBe(true);
    const focusOnly = selection({ isCollapsed: false, focusNode: node(true) });
    expect(shouldHandleEscape(outsidePane, focusOnly, layer)).toBe(true);
  });

  it("ignores Esc outside the pane with no selection in the layer", () => {
    // Collapsed selection (e.g. caret in the editor pane).
    expect(shouldHandleEscape(outsidePane, selection(), layer)).toBe(false);
    // Non-collapsed selection entirely outside the layer.
    const sel = selection({ isCollapsed: false, anchorNode: node(false), focusNode: node(false) });
    expect(shouldHandleEscape(outsidePane, sel, layer)).toBe(false);
    // No selection / no target at all.
    expect(shouldHandleEscape(null, null, layer)).toBe(false);
  });
});
