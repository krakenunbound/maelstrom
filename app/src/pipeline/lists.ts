import type { Block, StyledSpan } from "./types";
import type { Para } from "./paragraphs";
import { domSize, median } from "./lines";

// pdfjs delivers PHB bullet glyphs as control chars (U+0001 in symbol font
// TT1B1Eo00); "(cid:n)" is how OTHER extractors render them — match both.
// Bullet glyphs take an optional space. Plain hyphen markers require
// whitespace so "-2 penalty" is not mistaken for a list item. Em/en dash
// markers are intentionally absent here: they are used by MARKER_BREAK to split
// compact dash-list lines, but they stay as literal text so the editor keeps
// the source dash instead of rendering a generic bullet.
// eslint-disable-next-line no-control-regex
export const BULLET = /^(?:(?:\u0001|\(cid:\d+\)|[•◦▪‣])\s*|-\s+)/u;
export const ORDERED = /^(\d{1,2})(?:[.)]\s+|\s+(?=\p{Lu}))/u;

// Stricter marker set for the PARAGRAPH stage's marker break (see
// isMarkerBreak): glyph bullets plus em/en dash bullets whose item text starts
// uppercase after optional spacing. A dash line at a column edge after a wrap
// ("— often at the worst possible time.") is likelier prose than a list item,
// so lowercase dash continuations still do not force a break.
// eslint-disable-next-line no-control-regex
export const MARKER_BREAK = /^(?:(?:\u0001|\(cid:\d+\)|[•◦▪‣])\s*|[–—]\s*(?=\p{Lu}))/u;

/**
 * Should the paragraph stage force a line break before `text`? Exported for
 * paragraphs.ts (a marker line at the column's left edge has no indent/gap
 * cue to split on). Glyph bullets always break. An ordered marker breaks only
 * when the list is plausibly real: its number is 1 (a list opening) or the
 * PREVIOUS line is itself an ordered item (continuing a "1." "2." chain).
 * A lone "3." after plain prose is almost certainly a sentence wrap
 * ("...described in Chapter / 3. The d20 governs...") — breaking there would
 * hand groupLists a bogus item whose marker gets stripped (silent data loss).
 * The same sequence guard applies to bare numbered lists, which many books
 * typeset as `1 Item` instead of `1. Item`.
 */
export function isMarkerBreak(text: string, prevText: string): boolean {
  if (MARKER_BREAK.test(text)) return true;
  const m = text.match(ORDERED);
  if (!m) return false;
  return m[1] === "1" || ORDERED.test(prevText);
}

/** Tolerance (pts) when comparing a continuation line's x to the item text x. */
const X_TOL = 2;
/** Vertical gap > leading * this => paragraph break, not a continuation
 * (mirrors GAP_FACTOR in paragraphs.ts). */
const GAP_FACTOR_LISTS = 1.6;
/** Assumed leading as a multiple of font size when the previous block has a
 * single line and its own spacing cannot be measured (mirrors paragraphs.ts). */
const LEADING_RATIO = 1.45;

/**
 * Merge consecutive bullet/numbered paragraphs into list blocks; strip markers.
 *
 * `paras[i]`, when provided, is the source Para for `blocks[i]` (the
 * orchestrator passes the parallel array). The paragraph stage splits the
 * wrapped continuation lines of a list item into separate marker-less
 * paragraphs (their hanging indent triggers the indent cue); such a paragraph
 * is merged back into the preceding list item when its first line starts
 * at-or-right-of the item's TEXT x (the x of the fragment after the marker
 * glyph) minus X_TOL. Without geometry the fallback heuristic merges only
 * paragraphs starting with a lowercase letter.
 */
export function groupLists(blocks: Block[], paras?: (Para | undefined)[]): Block[] {
  // A misaligned parallel array is worse than none: ignore it entirely.
  if (paras && paras.length !== blocks.length) paras = undefined;
  const out: Block[] = [];
  let list: { type: "bulletList" | "orderedList"; items: StyledSpan[][]; start?: number } | null = null;
  // Ordered lists OPENED by a non-"1." item, keyed to the marker span to
  // restore: if such a list ends up a singleton it is demoted back to a
  // paragraph below (a lone "3." item is almost certainly a wrapped sentence,
  // not a list — stripping its marker would be silent data loss). Bullet
  // singletons stay lists: glyph markers are unambiguous.
  const demote = new Map<Block, StyledSpan>();
  let textX: number | undefined; // text x of the last list item, if known
  let lastPara: Para | undefined; // source Para of the last merged-in block
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const para = paras?.[i];
    const text = b.type === "paragraph" ? spanText(b.spans) : "";
    const bullet = b.type === "paragraph" && BULLET.test(text);
    const ordered = b.type === "paragraph" && !bullet && ORDERED.test(text);
    if (!bullet && !ordered) {
      if (b.type === "paragraph" && list?.items.length
          && isContinuation(text, para, textX) && !exceedsGap(para, lastPara)) {
        // Hanging-indent continuation: join onto the last item, de-hyphenating
        // like joinLines in paragraphs.ts (lowercase hyphen + lowercase start
        // strips the hyphen). Limitation shared with that stage: a genuinely
        // hyphenated compound broken at its hyphen ("half-elf") also loses it.
        const item = list.items[list.items.length - 1];
        const last = item[item.length - 1];
        const cont = b.spans.map(s => ({ ...s }));
        if (last && /\p{Ll}-$/u.test(last.text) && /^\p{Ll}/u.test(cont[0]?.text ?? "")) {
          last.text = last.text.slice(0, -1);
          item.push(...cont);
        } else {
          item.push({ text: " " }, ...cont);
        }
        lastPara = para;
        continue;
      }
      out.push(b);
      list = null;
      continue;
    }
    const kind = bullet ? "bulletList" : "orderedList";
    const re = bullet ? BULLET : ORDERED;
    const { spans: stripped, marker } = stripMarker(b.type === "paragraph" ? b.spans : [], re);
    if (spanText(stripped).trim() === "") continue; // lone glyph, drop
    if (!list || list.type !== kind) {
      // Preserve the ORIGINAL starting number so a list that begins at e.g. 30
      // (the second column of a two-column 1–55 list) doesn't restart at 1.
      // parseInt off the marker text ("30 " / "1. ") — the marker won't re-match
      // ORDERED, whose lookahead needs a following capital.
      const startNum: number = kind === "orderedList" && marker ? parseInt(marker.text, 10) : NaN;
      list = { type: kind, items: [], ...(startNum >= 1 ? { start: startNum } : {}) };
      out.push(list);
      if (kind === "orderedList" && marker && Number.isFinite(startNum) && startNum !== 1)
        demote.set(list, marker);
    }
    list.items.push(stripped);
    textX = markerTextX(para, re);
    lastPara = para;
  }
  // Demote non-initial ordered singletons: emit the original paragraph with
  // its marker restored (continuation text merged into the item is kept).
  return out.map(b => {
    const marker = demote.get(b);
    return marker && b.type === "orderedList" && b.items.length === 1
      ? { type: "paragraph" as const, spans: [marker, ...b.items[0]] }
      : b;
  });
}

/**
 * True when the candidate's first line sits a paragraph-sized vertical gap
 * below the previous block's last line. Leading is estimated from the previous
 * block's own line spacing when it has >= 2 lines, else from its font size.
 * Without geometry on both sides the check abstains (returns false).
 */
function exceedsGap(cand: Para | undefined, prev: Para | undefined): boolean {
  const candLine = cand?.lines[0];
  const prevLines = prev?.lines;
  if (!candLine || !prevLines?.length) return false;
  const prevLast = prevLines[prevLines.length - 1];
  const gaps = prevLines.slice(1).map((l, j) => l.y - prevLines[j].y).filter(g => g > 0);
  const leading = gaps.length ? median(gaps) : domSize(prevLast) * LEADING_RATIO;
  return candLine.y - prevLast.y > leading * GAP_FACTOR_LISTS;
}

const spanText = (spans: StyledSpan[]) => spans.map(s => s.text).join("");

/** Strip the list marker from the first span it matches in; also return the
 * marker as a span of its own (the matched text, with the source span's
 * styling) so a demoted singleton can have its marker restored verbatim. */
function stripMarker(
  spans: StyledSpan[], re: RegExp,
): { spans: StyledSpan[]; marker?: StyledSpan } {
  const copy = spans.map(s => ({ ...s }));
  let marker: StyledSpan | undefined;
  for (const s of copy) {
    const m = s.text.match(re);
    if (m) {
      marker = { ...s, text: m[0] };
      s.text = s.text.slice(m[0].length);
      break;
    }
  }
  return { spans: copy.filter(s => s.text !== ""), marker };
}

/**
 * x where the item's text starts on its first line (after the marker glyph).
 *
 * Note: ORDERED requires `\s+` after the number, but the raw fragment text here
 * is NOT the span text — when the space after "1." is synthetic (inserted by
 * buildSpans at a word gap) the joined fragment text has no space, the match
 * fails, and we degrade to heuristic mode. Acceptable: geometry is a bonus.
 */
function markerTextX(para: Para | undefined, re: RegExp): number | undefined {
  const line = para?.lines[0];
  if (!line || line.frags.length === 0) return undefined;
  const m = line.frags.map(fr => fr.text).join("").match(re);
  if (!m) return undefined;
  let consumed = m[0].length; // marker chars not yet attributed to a fragment
  for (const fr of line.frags) {
    if (consumed <= 0) return fr.x;
    if (consumed < fr.text.length) {
      // Marker ends mid-fragment (e.g. "1. Roll a d20." is one fragment):
      // estimate the text x proportionally to the chars the marker consumes.
      return fr.x + fr.width * (consumed / fr.text.length);
    }
    consumed -= fr.text.length;
  }
  return undefined; // the whole first line was the marker
}

function isContinuation(text: string, para: Para | undefined, textX: number | undefined): boolean {
  const line = para?.lines[0];
  if (line && textX !== undefined) {
    if (line.x < textX - X_TOL) return false;
    // A new body paragraph is first-line-indented to the SAME x as a list
    // item's hanging-indent text, so its opening line is indistinguishable from
    // a continuation. But a real continuation keeps EVERY line at the hanging
    // indent, whereas a body paragraph wraps back to the column's left edge.
    // So if any later line sits left of the item text, this is a fresh
    // paragraph, not a continuation — don't let the list swallow it.
    if (para && para.lines.length > 1 && para.lines.slice(1).some(l => l.x < textX - X_TOL)) {
      return false;
    }
    return true;
  }
  return /^\p{Ll}/u.test(text); // no geometry: merge only lowercase starts
}
