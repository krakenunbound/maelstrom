import { open } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

/** Show the native file-open dialog filtered to PDFs. Null if cancelled. */
export async function openPdfDialog(): Promise<string | null> {
  const selected = await open({
    filters: [{ name: "PDF", extensions: ["pdf"] }],
    multiple: false,
  });
  return typeof selected === "string" ? selected : null;
}

export interface LoadedDoc {
  doc: PDFDocumentProxy;
  /**
   * Release the document's worker/memory. pdfjs v6 puts destroy on the
   * loading TASK, not the doc proxy — hence this wrapper. Call when the
   * doc is replaced or the app unmounts. Safe to call more than once.
   */
  destroy: () => Promise<void>;
}

/** Read the file via the Tauri fs plugin and parse it with pdf.js. */
export async function loadPdf(path: string): Promise<LoadedDoc> {
  const data = await readFile(path);
  const loadingTask = getDocument({ data, useSystemFonts: true });
  const doc = await loadingTask.promise;
  return { doc, destroy: () => loadingTask.destroy() };
}
