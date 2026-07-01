import type { Fragment, FontProfile } from "./types";

const isBoldName = (f: string) => /bold|semibold|black|heavy/i.test(f);
const isItalicName = (f: string) => /italic|oblique/i.test(f);
export { isBoldName, isItalicName };

/** Family name with weight/style/small-caps suffixes removed (token-anchored —
 *  must not eat substrings of real names like "Script" or "Schoolbook"). */
export const stripFamily = (font: string) =>
  font.replace(/-?(semibold|bold|italic|oblique|regular|black|heavy)|sc(?=-|$)/gi, "");

/** Minimum chars at a size tier before it counts as a heading size. */
const MIN_HEADING_CHARS = 30;
/** Minimum total chars for a small companion font to count as a table font. */
const MIN_TABLE_CHARS = 500;

/** Build a document font profile from a representative fragment sample. */
export function buildFontProfile(frags: Fragment[]): FontProfile {
  const charCount = new Map<string, number>(); // "font@size" -> chars
  for (const fr of frags) {
    const key = `${fr.font}@${Math.round(fr.size)}`;
    charCount.set(key, (charCount.get(key) ?? 0) + fr.text.length);
  }
  const ranked = [...charCount.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) throw new Error("buildFontProfile: no fragments");
  const [bodyKey] = ranked[0];
  const bodyFont = bodyKey.slice(0, bodyKey.lastIndexOf("@"));
  const bodySize = Number(bodyKey.slice(bodyKey.lastIndexOf("@") + 1));
  const bodyFamily = stripFamily(bodyFont);

  // Heading candidates: distinct display fonts (not the body family or any
  // weight/style/small-caps variant of it) at sizes >= body + 1.
  const headingKeys = new Map<number, number>(); // size -> chars
  const headingFonts = new Map<number, Map<string, number>>(); // size -> font -> chars
  const tableCandidates = new Map<string, number>(); // font -> chars across size buckets
  for (const [key, chars] of ranked) {
    const font = key.slice(0, key.lastIndexOf("@"));
    const size = Number(key.slice(key.lastIndexOf("@") + 1));
    const family = stripFamily(font);
    if (family !== bodyFamily && size >= bodySize + 1 && chars > MIN_HEADING_CHARS) {
      headingKeys.set(size, (headingKeys.get(size) ?? 0) + chars);
      const byFont = headingFonts.get(size) ?? new Map<string, number>();
      byFont.set(font, (byFont.get(font) ?? 0) + chars);
      headingFonts.set(size, byFont);
    }
    // sans companion font smaller than body, heavy usage => table font
    if (family !== bodyFamily && size < bodySize) {
      tableCandidates.set(font, (tableCandidates.get(font) ?? 0) + chars);
    }
  }
  const tableFonts = new Set<string>();
  for (const [font, chars] of tableCandidates) {
    if (chars > MIN_TABLE_CHARS) tableFonts.add(font);
  }
  const dominantFont = (size: number): string => {
    let best = "";
    let bestChars = -1;
    for (const [font, chars] of headingFonts.get(size) ?? []) {
      if (chars > bestChars) { best = font; bestChars = chars; }
    }
    return best;
  };
  const headingSizes = [...headingKeys.keys()]
    .sort((a, b) => b - a)
    .slice(0, 4)
    .map((size, i) => ({ font: dominantFont(size), size, level: (i + 1) as 1 | 2 | 3 | 4 }));
  return { bodyFont, bodySize, headingSizes, tableFonts: [...tableFonts] };
}
