import type { Block, FontProfile, Fragment, StyledSpan } from "./types";
import type { Para } from "./paragraphs";
import { median } from "./lines";
import { isBoldName, isItalicName, stripFamily } from "./profile";

const SUP_SUB_MAX = 0.78;  // size ratio vs body that allows super/subscript
const SHIFT_MIN = 1.5;     // baseline shift (pts) to count as raised/lowered
const DROPCAP_MIN = 1.8;   // size ratio vs body that makes a 1-letter frag a drop cap
const WORD_GAP_RATIO = 0.12; // x-gap > size * this => word boundary (same rule as lineText)

const LABEL_MAX_LEN = 60;   // a run-in label is short; longer bold runs aren't labels
const LABEL_MAX_WORDS = 8;

/** Text + end index of the maximal run of consecutive bold spans from `start`. */
function boldRunAt(spans: StyledSpan[], start: number): { text: string; end: number } {
  let text = "";
  let i = start;
  while (i < spans.length && spans[i].bold) {
    text += spans[i].text;
    i++;
  }
  return { text, end: i };
}

/** True when a maximal bold run starts at `i` and reads like a run-in LABEL: a
 * short bold phrase ending in a colon (e.g. "0 Level:", "Cure Spells:"). */
function isLabelRunStart(spans: StyledSpan[], i: number): boolean {
  if (!spans[i]?.bold) return false;
  if (i > 0 && spans[i - 1].bold) return false; // not the start of the run
  const trimmed = boldRunAt(spans, i).text.trim();
  if (!trimmed.endsWith(":")) return false;
  if (trimmed.length > LABEL_MAX_LEN) return false;
  return trimmed.replace(/:$/, "").trim().split(/\s+/).length <= LABEL_MAX_WORDS;
}

/**
 * Split a paragraph at every interior bold run-in LABEL (bold text ending in a
 * colon, e.g. "0 Level:", "Nonstandard Point Buy:") so each label starts its
 * own indented paragraph instead of running into a wall of text. A paragraph
 * that BEGINS with such a label is indented too. Non-paragraph blocks pass
 * through unchanged.
 */
export function splitBoldLabels(block: Block): Block[] {
  if (block.type !== "paragraph") return [block];
  const spans = block.spans;
  const starts: number[] = [];
  for (let i = 0; i < spans.length; i++) if (isLabelRunStart(spans, i)) starts.push(i);
  if (starts.length === 0) return [block];
  const bounds = [...new Set([0, ...starts.filter(i => i > 0)])].sort((a, b) => a - b);
  const out: Block[] = [];
  for (let k = 0; k < bounds.length; k++) {
    const from = bounds[k];
    const to = k + 1 < bounds.length ? bounds[k + 1] : spans.length;
    const seg = spans.slice(from, to).map(s => ({ ...s }));
    if (seg.length > 0) seg[0] = { ...seg[0], text: seg[0].text.replace(/^\s+/, "") };
    const segSpans = seg.filter(s => s.text !== "");
    if (segSpans.length === 0) continue;
    const labelLed = isLabelRunStart(spans, from);
    out.push({
      type: "paragraph",
      spans: segSpans,
      ...(labelLed
        ? { attrs: { paragraphStyle: "indented-label" as const } }
        : block.attrs
          ? { attrs: block.attrs }
          : {}),
    });
  }
  return out.length > 0 ? out : [block];
}

/** Classify one paragraph into a heading or a styled-span paragraph. */
export function classifyParagraph(para: Para, profile: FontProfile): Block {
  const frags = para.lines.flatMap(l => l.frags);
  const tier = headingTier(frags, profile);
  if (tier) return { type: "heading", level: tier, spans: buildSpans(para, profile) };
  return {
    type: "paragraph",
    spans: buildSpans(para, profile),
    ...(para.paragraphStyle ? { attrs: { paragraphStyle: para.paragraphStyle } } : {}),
  };
}

function headingTier(frags: Fragment[], profile: FontProfile): 1 | 2 | 3 | 4 | null {
  const meaningful = frags.filter(fr => fr.text.trim());
  if (meaningful.length === 0) return null;
  const sizes = meaningful.map(fr => Math.round(fr.size));
  const allDisplay = sizes.every(s => s >= profile.bodySize + 1);
  if (!allDisplay) return null;
  // Size alone is not enough: body-family text at bodySize+1 (e.g. a lead
  // paragraph or sidebar) must not become a heading. Require a non-body
  // family or bold weight on every meaningful fragment.
  const bodyFamily = stripFamily(profile.bodyFont);
  const displayFont = meaningful.every(fr => stripFamily(fr.font) !== bodyFamily || isBoldName(fr.font));
  if (!displayFont) return null;
  const max = Math.max(...sizes);
  let best: { level: 1 | 2 | 3 | 4; d: number } | null = null;
  for (const h of profile.headingSizes) {
    const d = Math.abs(h.size - max);
    if (d <= 2 && (!best || d < best.d)) best = { level: h.level, d };
  }
  if (best) return best.level;
  // Chapter-scale fonts can fall under the profile's char floor and never make
  // headingSizes; display text clearly above every known tier is still an H1.
  const ceiling = profile.headingSizes.length
    ? Math.max(...profile.headingSizes.map(h => h.size))
    : profile.bodySize + 2;
  return max > ceiling + 2 ? 1 : null;
}

/** Build styled spans: bold/italic from fonts, sup/sub from geometry, drop caps merged. */
function buildSpans(para: Para, profile: FontProfile): StyledSpan[] {
  const spans: StyledSpan[] = [];
  for (const line of para.lines) {
    // Baseline of the line's body text. Super/subscript fragments are excluded
    // (the lower-middle median would otherwise pick a raised baseline on a
    // two-fragment line); a line of only small fragments keeps its anchor y.
    const bodyYs = line.frags
      .filter(fr => fr.size > profile.bodySize * SUP_SUB_MAX)
      .map(fr => fr.y);
    const baseline = bodyYs.length ? median(bodyYs) : line.y;
    let prevEnd = -Infinity;
    let afterDropCap = false;
    for (let i = 0; i < line.frags.length; i++) {
      const fr = line.frags[i];
      const text = fr.text;
      if (spans.length === 0 && i === 0 && text.length === 1 &&
          fr.size >= profile.bodySize * DROPCAP_MIN && /[A-Z]/.test(text)) {
        spans.push({ text }); // drop cap: plain letter; next span continues the word
        prevEnd = fr.x + fr.width;
        afterDropCap = true;
        continue;
      }
      const small = fr.size <= profile.bodySize * SUP_SUB_MAX;
      const span: StyledSpan = { text };
      if (isBoldName(fr.font)) span.bold = true;
      if (isItalicName(fr.font)) span.italic = true;
      if (small && baseline - fr.y >= SHIFT_MIN) span.sup = true;
      else if (small && fr.y - baseline >= SHIFT_MIN) span.sub = true;
      // Word-gap space between same-line fragments (same rule as lineText).
      // Skipped after a drop cap (it continues the word) and for sup/sub
      // (markers attach to the preceding word).
      if (i > 0 && !afterDropCap && !span.sup && !span.sub &&
          fr.x - prevEnd > fr.size * WORD_GAP_RATIO &&
          !span.text.startsWith(" ") && !spans[spans.length - 1]?.text.endsWith(" ")) {
        span.text = " " + span.text;
      }
      pushSpan(spans, span, i === 0 && spans.length > 0);
      prevEnd = fr.x + fr.width;
      afterDropCap = false;
    }
  }
  return mergeAdjacent(spans);
}

function pushSpan(spans: StyledSpan[], span: StyledSpan, lineStart: boolean) {
  if (lineStart && spans.length) {
    const prev = spans[spans.length - 1];
    if (/\p{Ll}-$/u.test(prev.text) && /^\p{Ll}/u.test(span.text) && sameStyle(prev, span)) {
      prev.text = prev.text.slice(0, -1) + span.text; // de-hyphenate across lines
      return;
    }
    if (!prev.text.endsWith(" ") && !span.text.startsWith(" ")) span.text = " " + span.text;
  }
  spans.push(span);
}

const sameStyle = (a: StyledSpan, b: StyledSpan) =>
  !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.sup === !!b.sup && !!a.sub === !!b.sub;

function mergeAdjacent(spans: StyledSpan[]): StyledSpan[] {
  const out: StyledSpan[] = [];
  for (const s of spans) {
    const prev = out[out.length - 1];
    if (prev && sameStyle(prev, s)) prev.text += s.text;
    else out.push({ ...s });
  }
  for (const s of out) s.text = s.text.replace(/\s+/g, " ");
  if (out.length) {
    out[0].text = out[0].text.replace(/^ /, "");
    out[out.length - 1].text = out[out.length - 1].text.replace(/ $/, "");
  }
  return out.filter(s => s.text !== "");
}
