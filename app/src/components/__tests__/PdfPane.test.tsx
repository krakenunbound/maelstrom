// @vitest-environment jsdom
//
// Regression tests for Task 19 Fix 3: a PdfPane mounted with initialPage must
// report ONLY that page on mount. The old implementation used useState(1) and
// applied initialPage in an effect, so the page-notify effect first fired with
// pageNo=1 and then again with the restored page — App saw a 1 → savedPage
// "change" and marked a freshly opened project dirty.
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";

// pdfjs-dist references DOMMatrix at module-evaluation time; jsdom has none.
// vi.hoisted runs before the import statements below, so the stub is in place
// when PdfPane (and through it pdfjs-dist) loads. Never used by these tests —
// the render path is never reached (pane width stays 0 in jsdom).
vi.hoisted(() => {
  (globalThis as Record<string, unknown>).DOMMatrix ??= class DOMMatrix {};
});

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { PDFDocumentProxy } from "pdfjs-dist";
import PdfPane from "../PdfPane";

// jsdom has no ResizeObserver; PdfPane only needs construct/observe/disconnect.
beforeAll(() => {
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

/** Minimal stand-in for PDFDocumentProxy. getPage never resolves, which is
 * fine: in jsdom the pane width stays 0, so the render effect bails before
 * ever requesting a page. */
function fakeDoc(numPages: number): PDFDocumentProxy {
  return {
    numPages,
    getPage: vi.fn(() => new Promise(() => {})),
  } as unknown as PDFDocumentProxy;
}

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mountPane(props: Parameters<typeof PdfPane>[0]) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<PdfPane {...props} />);
  });
  return host;
}

describe("PdfPane initial page", () => {
  it("mounting with initialPage notifies ONLY that page (never page 1 first)", () => {
    const onPageChange = vi.fn();
    mountPane({ doc: fakeDoc(100), initialPage: 42, onPageChange });
    expect(onPageChange.mock.calls).toEqual([[42]]);
  });

  it("renders the initial page in the toolbar input from the first paint", () => {
    const host = mountPane({ doc: fakeDoc(100), initialPage: 42 });
    const input = host.querySelector<HTMLInputElement>(".pdf-page-input");
    expect(input?.value).toBe("42");
  });

  it("clamps an out-of-range initialPage to the document length", () => {
    const onPageChange = vi.fn();
    mountPane({ doc: fakeDoc(5), initialPage: 999, onPageChange });
    expect(onPageChange.mock.calls).toEqual([[5]]);
  });

  it("defaults to page 1 without initialPage", () => {
    const onPageChange = vi.fn();
    mountPane({ doc: fakeDoc(10), onPageChange });
    expect(onPageChange.mock.calls).toEqual([[1]]);
  });
});
