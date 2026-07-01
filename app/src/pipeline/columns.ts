import type { Fragment } from "./types";

const MERGE_GAP = 8;    // x-intervals closer than this merge into one band
const MIN_BAND = 30;    // ignore slivers narrower than this
const FULL_WIDTH_ARTIFACT_RATIO = 0.7;
const REPEATED_GLYPH_RATIO = 0.6;
/** A fragment whose per-character advance is at least this multiple of its
 * point size is a stretched rule, not text (see lines.ts for the same test). */
const RULE_GLYPH_WIDTH_RATIO = 2.5;

function sortReading(frags: Fragment[]): Fragment[] {
  return [...frags].sort((a, b) => (Math.abs(a.y - b.y) > 2 ? a.y - b.y : a.x - b.x));
}

function contentWidth(frags: Fragment[]): number {
  const left = Math.min(...frags.map(f => f.x));
  const right = Math.max(...frags.map(f => f.x + f.width));
  return right - left;
}

/** Some PDFs expose decorative rules/borders as wide text runs (for example
 * `pqqqq...rs` in a border font). They are layout artifacts, not content, and
 * because they span the page they bridge the gutter so detection sees one wide
 * column and reads straight across both — interleaving the columns. Drop them
 * before band detection. Only full-width fragments qualify (so a real wide
 * word in one column is never touched), recognized two ways: a repeated-glyph
 * run, OR a stretched rule whose per-character advance dwarfs its size (catches
 * short runs like 7-char "pqqqqrs" that the repeated-glyph floor misses). */
function isDecorativeArtifact(f: Fragment, pageContentWidth: number): boolean {
  if (f.width < pageContentWidth * FULL_WIDTH_ARTIFACT_RATIO) return false;
  const compact = f.text.replace(/\s+/g, "");
  if (compact.length === 0) return false;
  if (f.size > 0 && f.width / compact.length >= f.size * RULE_GLYPH_WIDTH_RATIO) return true;
  if (compact.length < 8) return false;
  const counts = new Map<string, number>();
  for (const ch of compact) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  const maxCount = Math.max(...counts.values());
  return maxCount / compact.length >= REPEATED_GLYPH_RATIO;
}

/** Split fragments into reading-ordered column groups using x-coverage gaps. */
export function detectColumns(frags: Fragment[]): Fragment[][] {
  if (frags.length === 0) return [];
  const pageContentWidth = contentWidth(frags);
  const contentFrags = frags.filter(f => !isDecorativeArtifact(f, pageContentWidth));
  if (contentFrags.length === 0) return [];
  const intervals = contentFrags
    .map(f => [f.x, f.x + f.width] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const bands: [number, number][] = [];
  for (const [s, e] of intervals) {
    const last = bands[bands.length - 1];
    if (last && s <= last[1] + MERGE_GAP) last[1] = Math.max(last[1], e);
    else bands.push([s, e]);
  }
  const wide = bands.filter(([s, e]) => e - s >= MIN_BAND);
  if (wide.length <= 1) return [sortReading(contentFrags)];
  return wide.map(([s, e]) =>
    sortReading(contentFrags.filter(f => {
      const mid = f.x + f.width / 2;
      return mid >= s - MERGE_GAP && mid <= e + MERGE_GAP;
    }))
  ).filter(col => col.length > 0);
}
