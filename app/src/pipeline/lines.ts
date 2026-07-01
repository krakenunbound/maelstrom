import type { Fragment, Line } from "./types";

/** A line is "small" if every fragment is at most this ratio of the neighbor's
 * body size — mirrors the planned SUP_SUB_MAX in the classification stage. */
const SMALL_RATIO = 0.78;
/** Max baseline distance (as a fraction of the neighbor's body size) for
 * rescuing an all-small line into that neighbor. */
const RESCUE_BASELINE = 0.5;
/** Max baseline shift of a super/subscript as a fraction of ITS OWN (small)
 * glyph size. RESCUE_BASELINE alone scales by the neighbor's size, which
 * balloons under a large heading (a 25pt heading gives a 12.5pt catch radius)
 * and wrongly swallows the first body line sitting a normal line-height below.
 * A genuine sup/sub is shifted at most ~0.9x its own size; a full body line is
 * a whole line-height (>1x its size) away — so this gate separates them. */
const SUP_SHIFT_MAX = 0.9;

/** Max fragment size on a line — treated as the line's body size. */
export function domSize(line: Line): number {
  let max = 0;
  for (const fr of line.frags) if (fr.size > max) max = fr.size;
  return max;
}

/** Lower-middle median: for even-length input, prefer the smaller of the two
 * middle values. Line metrics skew high (headings, paragraph gaps), so when
 * forced to pick we bias toward the body-text value. */
export function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

/** A fragment whose PER-CHARACTER advance is at least this multiple of its
 * point size is a stretched rule, not text. */
const RULE_GLYPH_WIDTH_RATIO = 2.5;

/** True for a stretched border-font rule fragment. Border rules come in two
 * shapes — separate single glyphs (`p` `q` `q` `r` `s` in "IndecisionLines")
 * or one long run (`pqqqqrs`, w≈495 at 11pt) — but both share the same tell:
 * each glyph's advance is several times the font size, where a real letter's
 * advance is a fraction of it. Measuring PER CHARACTER (not total width)
 * catches both regardless of run length. */
function isRuleGlyph(fr: Fragment): boolean {
  const t = fr.text.replace(/\s+/g, "");
  return t.length > 0 && fr.size > 0 && fr.width / t.length >= fr.size * RULE_GLYPH_WIDTH_RATIO;
}

/** A decorative horizontal rule is emitted as several stretched single-glyph
 * fragments on one baseline (assembling into junk like "pqqrs"). A line that is
 * ENTIRELY such glyphs is a rule, not text — drop it. Requiring the whole line
 * (not a lone fragment) avoids nuking a real wide glyph that sits among words. */
function isRuleLine(line: Line): boolean {
  return line.frags.length > 0 && line.frags.every(isRuleGlyph);
}

/** Group reading-ordered fragments into lines by baseline proximity. */
export function assembleLines(frags: Fragment[]): Line[] {
  const sorted = [...frags].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Line[] = [];
  for (const fr of sorted) {
    const tol = Math.max(2, fr.size * 0.35);
    const line = lines[lines.length - 1];
    if (line && Math.abs(fr.y - line.y) <= tol) {
      line.frags.push(fr);
    } else {
      lines.push({ frags: [fr], x: fr.x, y: fr.y, width: fr.width });
    }
  }
  // Rescue pass: a superscript/subscript fragment (small size, shifted
  // baseline) can anchor its own line and orphan itself from its body text.
  // Merge any line whose fragments are ALL small relative to an adjacent
  // line into that neighbor when their baselines are close.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const maxSize = domSize(line);
    let target: Line | undefined;
    let bestDist = Infinity;
    for (const cand of [lines[i - 1], lines[i + 1]]) {
      if (!cand) continue;
      const body = domSize(cand);
      const dist = Math.abs(line.y - cand.y);
      if (
        maxSize <= body * SMALL_RATIO &&
        dist <= body * RESCUE_BASELINE &&
        dist <= maxSize * SUP_SHIFT_MAX &&
        dist < bestDist
      ) {
        target = cand;
        bestDist = dist;
      }
    }
    if (target) {
      target.frags.push(...line.frags); // keep the target's anchor y
      lines.splice(i, 1);
      i--;
    }
  }
  const kept = lines.filter(line => !isRuleLine(line));
  for (const line of kept) {
    line.frags.sort((a, b) => a.x - b.x);
    line.x = line.frags[0].x;
    const last = line.frags[line.frags.length - 1];
    line.width = last.x + last.width - line.x;
  }
  return kept;
}

/** Joined text of a line, inserting spaces at real word gaps. */
export function lineText(line: Line): string {
  let out = "";
  let prevEnd = -Infinity;
  for (const fr of line.frags) {
    const gap = fr.x - prevEnd;
    if (out && gap > fr.size * 0.12 && !out.endsWith(" ") && !fr.text.startsWith(" ")) out += " ";
    out += fr.text;
    prevEnd = fr.x + fr.width;
  }
  return out.replace(/\s+/g, " ").trim();
}
