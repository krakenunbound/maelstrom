import type { Line } from "./types";
import { domSize, lineText, median } from "./lines";
import { stripFamily } from "./profile";

/** The font family (weight/italic-normalized) covering the most width on a
 * line — robust to a stray italic word or a single drop-cap glyph. */
function dominantFamily(line: Line): string {
  const byFamily = new Map<string, number>();
  for (const fr of line.frags) {
    const fam = stripFamily(fr.font);
    byFamily.set(fam, (byFamily.get(fam) ?? 0) + Math.max(1, fr.width));
  }
  let best = "";
  let bestW = -1;
  for (const [fam, w] of byFamily) if (w > bestW) { best = fam; bestW = w; }
  return best;
}
// Value import from lists is safe: lists only imports a TYPE from this module,
// so there is no runtime cycle.
import { isMarkerBreak, ORDERED } from "./lists";

export interface Para {
  lines: Line[];
  text: string;
  paragraphStyle?: "indented-label";
}

export interface ParagraphAssemblyOptions {
  /**
   * PDF prose wrapped around art often shifts the next visual line far right.
   * In relaxed mode, indentation is only a paragraph break when the previous
   * line looks complete and the new line looks like a paragraph opening.
   */
  relaxedIndentBreaks?: boolean;
}

const INDENT_MIN = 5;     // pts of first-line indent that signal a new paragraph
const GAP_FACTOR = 1.6;   // vertical gap > reference line-gap * this => new paragraph
const LEADING_RATIO = 1.45; // upper bound on normal leading as a multiple of font size
// Assumed leading (as a multiple of body size) when a column has no measurable
// inter-line gaps to take a median of (single line, or coincident baselines).
const FALLBACK_LEADING = 1.3;

/** Merge lines into paragraphs using indent and spacing cues; de-hyphenate joins. */
export function assembleParagraphs(
  lines: Line[],
  columnLeft: number,
  options: ParagraphAssemblyOptions = {},
): Para[] {
  if (lines.length === 0) return [];
  // Reference inter-line gap: the median observed gap, capped at typical
  // leading for the column's body size. The cap matters when paragraph gaps
  // dominate the sample (e.g. only two lines), which would otherwise inflate
  // the median so far that no gap ever counts as a break.
  const bodySize = median(lines.map(domSize));
  const gaps = lines.slice(1).map((l, i) => l.y - lines[i].y).filter(g => g > 0);
  const medGap = Math.min(
    gaps.length ? median(gaps) : bodySize * FALLBACK_LEADING,
    bodySize * LEADING_RATIO,
  );

  const paras: Line[][] = [[lines[0]]];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const cur = lines[i];
    const bigGap = cur.y - prev.y > medGap * GAP_FACTOR;
    // A list-marker line opens a new paragraph: list items sit AT the
    // column's left edge, so neither indent nor gap separates them from the
    // text above (the list stage later turns these paragraphs into items).
    // isMarkerBreak is deliberately stricter than the list stage's markers:
    // dash bullets never break (a dash at the column edge after a wrap is
    // likelier prose), and ordered markers need a plausible list context —
    // see lists.ts.
    const text = lineText(cur);
    const prevText = lineText(prev);
    const indented = cur.x - columnLeft > INDENT_MIN;
    const indentBreak = options.relaxedIndentBreaks
      ? relaxedIndentBreak(prev, cur, lines[i + 1], columnLeft, prevText, text)
      : indented;
    const marker = isMarkerBreak(text, prevText) || continuesOrderedSequence(paras, columnLeft, text);
    const standaloneLabel = options.relaxedIndentBreaks && isIndentedStandaloneLabelLine(cur, columnLeft);
    const labelBreak =
      options.relaxedIndentBreaks &&
      !standaloneLabel &&
      isInlineLabelText(text) &&
      shouldBreakBeforeInlineLabel(prevText, text);
    // A clear font-size jump between adjacent lines marks a heading/body
    // boundary: a heading line (larger display font) must start its own
    // paragraph, or classification absorbs it into the body and it renders as
    // plain inline text. Guard drop caps — a lone oversized initial letter
    // (1-char line) belongs WITH its paragraph (classify merges it into the
    // first word), so it must NOT trigger a split.
    const sCur = domSize(cur);
    const sPrev = domSize(prev);
    const bigger = Math.max(sCur, sPrev);
    const smaller = Math.min(sCur, sPrev);
    const biggerLine = sCur >= sPrev ? cur : prev;
    const isDropCap =
      biggerLine.frags.length === 1 && biggerLine.frags[0].text.trim().length <= 1;
    const sizeBreak = smaller > 0 && bigger >= smaller * 1.2 && !isDropCap;
    // A change in dominant font FAMILY marks a heading/body boundary even when
    // the sizes are close: a sub-label set in a display font at near-body size
    // (e.g. the blue "Name" / "Hit Dice" / "Speed" labels in Pterra-dactyl @10
    // over CelestiaAntiqua @9 body) would otherwise merge into the paragraph.
    // stripFamily normalizes weight/italic, so body regular vs italic never
    // counts; a lone drop-cap glyph can't flip a line's dominant family.
    // ...but a drop cap is a different font from the body too, and must stay
    // WITH its paragraph — exclude it (same guard as the size break).
    const familyBreak = !isDropCap && dominantFamily(cur) !== dominantFamily(prev);
    if (bigGap || indentBreak || marker || sizeBreak || standaloneLabel || labelBreak || familyBreak)
      paras.push([cur]);
    else paras[paras.length - 1].push(cur);
  }
  return paras.map(ls => ({
    lines: ls,
    text: joinLines(ls.map(lineText)),
    ...(ls.length === 1 && isIndentedStandaloneLabelLine(ls[0], columnLeft)
      ? { paragraphStyle: "indented-label" as const }
      : {}),
  }));
}

function isIndentedStandaloneLabelLine(line: Line, columnLeft: number): boolean {
  return line.x - columnLeft > INDENT_MIN && isStandaloneLabelText(lineText(line));
}

function relaxedIndentBreak(
  prev: Line,
  cur: Line,
  next: Line | undefined,
  columnLeft: number,
  prevText: string,
  curText: string,
): boolean {
  if (cur.x - columnLeft <= INDENT_MIN) return false;
  if (prev.x > columnLeft + INDENT_MIN) {
    // The previous line is itself indented — typically a list item's
    // hanging-indent continuation, whose x coincides with a new paragraph's
    // first-line indent. Only break here if `cur` has the indent-then-dedent
    // signature of a real paragraph: an indented opening whose NEXT line wraps
    // back to the column edge. A genuine hanging-indent continuation keeps its
    // following lines at the hanging indent, so it won't qualify.
    if (!next || next.x - columnLeft > INDENT_MIN) return false;
  }
  return endsParagraphLike(prevText) && startsParagraphLike(curText);
}

function endsParagraphLike(text: string): boolean {
  return /[.!?][)"'\]]?$/u.test(text.trim());
}

function startsParagraphLike(text: string): boolean {
  return /^[("'“‘\[]?\p{Lu}/u.test(text.trim());
}

function isStandaloneLabelText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length > 95) return false;
  const match = /^([A-Z][A-Za-z0-9’' -]{1,42}:)\s+\S/.exec(trimmed);
  if (!match) return false;
  const label = match[1].slice(0, -1);
  if (label.split(/\s+/).length > 6) return false;
  return /[.!?)]$/.test(trimmed);
}

function isInlineLabelText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length > 180) return false;
  const match = /^([\p{Lu}][\p{L}0-9’',() -]{1,55}:)\s+\S/u.exec(trimmed);
  if (!match) return false;
  const label = match[1].slice(0, -1);
  if (label.split(/\s+/).length > 7) return false;
  return true;
}

function shouldBreakBeforeInlineLabel(prevText: string, curText: string): boolean {
  const prev = prevText.trim();
  const cur = curText.trim();
  if (!prev || !cur) return false;
  if (!endsParagraphLike(prev)) return false;
  const firstWord = cur.split(/\s+/, 1)[0] ?? "";
  // Avoid splitting ordinary sentence continuations such as "However:" or
  // "Note:"; this rule is for glossary/spell entries with a title-cased label.
  return firstWord.length > 1 && /^[\p{Lu}][\p{Ll}’']+/u.test(firstWord);
}

function continuesOrderedSequence(paras: Line[][], columnLeft: number, curText: string): boolean {
  const curNum = orderedNumber(curText);
  if (curNum === null) return false;
  for (let i = paras.length - 1; i >= 0; i--) {
    const first = paras[i][0];
    const prevNum = first ? orderedNumber(lineText(first)) : null;
    if (prevNum !== null) return curNum === prevNum + 1;
    if (!first || first.x - columnLeft <= INDENT_MIN) return false;
  }
  return false;
}

function orderedNumber(text: string): number | null {
  const match = text.trim().match(ORDERED);
  return match ? Number(match[1]) : null;
}

function joinLines(texts: string[]): string {
  let out = "";
  for (const t of texts) {
    if (!out) { out = t; continue; }
    if (/\p{Ll}-$/u.test(out) && /^\p{Ll}/u.test(t)) out = out.slice(0, -1) + t; // de-hyphenate
    else out += " " + t;
  }
  return out;
}
