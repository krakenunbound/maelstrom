import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { Fragment, FontProfile } from "../pipeline/types";
import { buildFontProfile } from "../pipeline/profile";

/**
 * Extract positioned text fragments from a page.
 *
 * Mapping mirrors scripts/capture-fixtures.mjs EXACTLY (the fixtures the
 * pipeline tests were captured with) — keep the two in sync:
 *  - getOperatorList() first so fonts are resolved into commonObjs
 *  - commonObjs name lookup with try/catch fallback to the internal id
 *  - subset prefix ("ABCDEF+") stripped
 *  - size = hypot(transform[2], transform[3])
 *  - y = viewportHeight - ty  (top-down, baseline)
 *  - same rounding (size to 0.1; x/y/width/height to 0.01)
 */
export async function extractFragments(page: PDFPageProxy): Promise<Fragment[]> {
  await page.getOperatorList(); // ensure fonts are resolved into commonObjs
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const frags: Fragment[] = [];
  for (const item of tc.items) {
    if (!("str" in item) || item.str === "") continue;
    let font = item.fontName;
    try {
      const f = page.commonObjs.get(item.fontName) as { name?: string } | null;
      if (f?.name) font = f.name;
    } catch {
      /* font not resolved yet — keep internal id */
    }
    font = font.includes("+") ? font.split("+").pop()! : font;
    const [, , c, d, tx, ty] = item.transform as number[];
    frags.push({
      text: item.str,
      font,
      size: Math.round(Math.hypot(c, d) * 10) / 10,
      x: Math.round(tx * 100) / 100,
      y: Math.round((vp.height - ty) * 100) / 100, // top-down
      width: Math.round(item.width * 100) / 100,
      height: Math.round(item.height * 100) / 100,
    });
  }
  return frags;
}

/** Page numbers (1-based) of up to `count` evenly spaced sample pages. */
export function samplePageNumbers(numPages: number, count = 10): number[] {
  const n = Math.min(count, numPages);
  const pages = new Set<number>();
  for (let i = 0; i < n; i++) {
    pages.add(Math.min(numPages, Math.max(1, Math.round(((i + 0.5) / n) * numPages))));
  }
  return [...pages].sort((a, b) => a - b);
}

/**
 * Build a FontProfile from fragments of ~10 evenly spaced pages.
 * Returns null for documents with no extractable text (buildFontProfile
 * throws on empty input).
 */
export async function buildProfileFromDoc(doc: PDFDocumentProxy): Promise<FontProfile | null> {
  const frags: Fragment[] = [];
  for (const pno of samplePageNumbers(doc.numPages)) {
    const page = await doc.getPage(pno);
    frags.push(...(await extractFragments(page)));
  }
  if (frags.length === 0) return null;
  return buildFontProfile(frags);
}
