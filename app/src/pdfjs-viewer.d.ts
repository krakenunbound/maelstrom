// Minimal ambient types for the parts of pdf.js's viewer bundle we use.
// pdfjs-dist ships viewer types under types/web/ but with no .d.ts co-located
// next to web/*.mjs and no typesVersions mapping, so a bare subpath import is
// untyped. We only use TextLayerBuilder (rendering + smooth text selection).
declare module "pdfjs-dist/web/pdf_viewer.mjs" {
  import type { PDFPageProxy } from "pdfjs-dist";

  export class TextLayerBuilder {
    /** The `.textLayer` element holding the positioned text spans. */
    div: HTMLDivElement;
    constructor(options: {
      pdfPage: PDFPageProxy;
      enablePermissions?: boolean;
      onAppend?: (div: HTMLDivElement) => void;
      abortSignal?: AbortSignal;
    });
    render(options: { viewport: ReturnType<PDFPageProxy["getViewport"]> }): Promise<void>;
    cancel(): void;
    hide(): void;
    show(): void;
  }
}
