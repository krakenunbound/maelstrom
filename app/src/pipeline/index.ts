import type { Block, FontProfile, Fragment, Line } from "./types";
import { detectColumns } from "./columns";
import { assembleLines } from "./lines";
import { extractTables } from "./tables";
import { assembleParagraphs } from "./paragraphs";
import { classifyParagraph, splitBoldLabels } from "./classify";
import { groupLists } from "./lists";
import { applyRules, BUILTIN_RULES, type Rule } from "./rules";
import { stripFamily } from "./profile";
import { toTipTap } from "./serialize";
import { findTableRegions } from "./tableRegions";

/** Reference left edge for indent detection: the MODAL line x (1pt buckets).
 * `min(x)` is broken on real pages — outdented headings and rotated marginalia
 * sit left of the body column, which would make every body line look
 * "indented" and split one paragraph per line. Ties prefer the smaller x;
 * tiny columns (< 3 lines) fall back to min x.
 *
 * RISK: the smaller-x tie-break can pick a far-left outlier bucket (e.g. a
 * column where outdented heads tie with body lines), making every body line
 * look indented again — over-splitting. Upgrade path if it bites: break ties
 * toward the bucket whose lines hold MORE fragments (body text), not the
 * leftmost. */
export function modalLeft(lines: Line[]): number {
  if (lines.length === 0) return 0;
  const min = Math.min(...lines.map(l => l.x));
  if (lines.length < 3) return min;
  const counts = new Map<number, number>();
  for (const l of lines) {
    const bucket = Math.round(l.x);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  let bestX = Infinity;
  let bestN = 0;
  for (const [x, n] of counts) {
    if (n > bestN || (n === bestN && x < bestX)) { bestX = x; bestN = n; }
  }
  return bestX;
}

/** A fragment starting this many pts left of the column's modal left edge is
 * marginalia. Calibrated on the PHB fixtures: rotated sidebar text ("RACES",
 * "CHAPTER 2:") and page folios sit 34-47pt out, while legitimate outdented
 * heads ("Class Features", "HALF-ELF RACIAL TRAITS") sit only ~9pt out.
 * An end-of-fragment test would NOT work: the rotated "CHAPTER 2:" overlaps
 * the body column's left edge. */
const MARGINALIA_OUT = 20;

/** Drop marginalia fragments (and lines left empty by that) from a column.
 * Rotated sidebar text shares baselines with body lines, so it pollutes
 * paragraph text mid-sentence if left in. Lines that are PURE marginalia
 * (page folios, rotated chapter banners) disappear entirely. Right-edge
 * sidebars are not handled here — on the fixture pages they form their own
 * narrow column (see the known-limitation note on recompose).
 *
 * Position alone is not enough: hanging-indent layouts (glossaries) outdent
 * BODY-font first lines 18-36pt, which would be silently eaten by a pure
 * x-threshold. A fragment is only stripped when it ALSO differs from the
 * document body stylistically — different font family or point size. The
 * fixture marginalia all clears this gate (Pterra 10-12pt banners,
 * MasonRegular 24pt folios vs CelestiaAntiqua 9pt body). Exported for tests. */
export function stripMarginalia(lines: Line[], profile: FontProfile): Line[] {
  const modal = modalLeft(lines);
  const bodyFamily = stripFamily(profile.bodyFont);
  const bodySize = Math.round(profile.bodySize);
  const isMarginalia = (fr: Fragment) =>
    fr.x < modal - MARGINALIA_OUT &&
    (stripFamily(fr.font) !== bodyFamily || Math.round(fr.size) !== bodySize);
  const out: Line[] = [];
  for (const line of lines) {
    const frags = line.frags.filter(fr => !isMarginalia(fr));
    if (frags.length === 0) continue;
    if (frags.length === line.frags.length) { out.push(line); continue; }
    const last = frags[frags.length - 1];
    out.push({ frags, x: frags[0].x, y: line.y, width: last.x + last.width - frags[0].x });
  }
  return out;
}

export interface RecomposeOptions {
  /** Built-in/custom cleanup rules to apply after layout reconstruction. */
  rules?: Rule[];
  /** Automatic PDF-layout table detection. Normal editor sends disable this. */
  detectTables?: boolean;
}

/** Full pipeline: positioned fragments -> TipTap document JSON.
 *
 * KNOWN LIMITATION (Task 10 finding): a table spanning the full page width is
 * split down the middle by detectColumns — each half is reconstructed as its
 * own table (the Barbarian class table arrives as a 4-col and a 2-col table).
 * Region selection (Task 15) is the practical answer: the user hands the
 * pipeline just the table area, which is a single column. Whole-page
 * recompose is a dev/preview path.
 *
 * Block order: a column's tables serialize AFTER all of its prose — a table's
 * mid-column position between paragraphs is not preserved. */
const spansText = (spans: { text: string }[]) => spans.map(s => s.text).join("");
/** A paragraph that ends a sentence/clause (or with a closing bracket/quote). */
const endsSentence = (text: string) => /[.!?:;)\]"'”’]\s*$/.test(text.trim());
const startsLower = (text: string) => /^\s*\p{Ll}/u.test(text);

/** Join a paragraph that runs off the bottom of one column into the top of the
 * next: if the previous column's LAST block is a paragraph that doesn't finish
 * a sentence and this column's FIRST block is a paragraph starting lowercase,
 * it's one wrapped sentence ("...for" + "example, ...") — merge them so the
 * column break doesn't split it mid-sentence. */
function joinAcrossColumnBreak(prevBlocks: Block[], colBlocks: Block[]): void {
  const prev = prevBlocks[prevBlocks.length - 1];
  const next = colBlocks[0];
  if (prev?.type !== "paragraph" || next?.type !== "paragraph") return;
  if (endsSentence(spansText(prev.spans)) || !startsLower(spansText(next.spans))) return;
  const last = prev.spans[prev.spans.length - 1];
  const first = next.spans[0];
  if (last && /\p{Ll}-$/u.test(last.text) && /^\p{Ll}/u.test(first?.text ?? "")) {
    last.text = last.text.slice(0, -1); // de-hyphenate a word broken at the column edge
    prev.spans.push(...next.spans);
  } else {
    prev.spans.push({ text: " " }, ...next.spans);
  }
  colBlocks.shift();
}

/** Prose pipeline for a non-table fragment segment: columns → lines →
 * paragraphs → classification → lists. Returns blocks (rules not yet applied). */
function proseBlocks(frags: Fragment[], profile: FontProfile, detectTables: boolean): Block[] {
  const blocks: Block[] = [];
  for (const column of detectColumns(frags)) {
    const lines = assembleLines(column);
    const { tables, rest } = detectTables
      ? extractTables(lines, profile)
      : { tables: [], rest: lines };
    const body = stripMarginalia(rest, profile);
    const columnLeft = modalLeft(body);
    const paras = assembleParagraphs(body, columnLeft, { relaxedIndentBreaks: !detectTables });
    const classified = paras.map(p => classifyParagraph(p, profile));
    // paras is 1:1 parallel to classified — groupLists uses the geometry to
    // merge hanging-indent continuation lines back into their list items.
    const colBlocks: Block[] = groupLists(classified, paras).flatMap(splitBoldLabels);
    colBlocks.push(...(tables as Block[]));
    if (blocks.length > 0) joinAcrossColumnBreak(blocks, colBlocks);
    blocks.push(...colBlocks);
  }
  return blocks;
}

export function recompose(
  frags: Fragment[],
  profile: FontProfile,
  rulesOrOptions?: Rule[] | RecomposeOptions,
) {
  const options: RecomposeOptions = Array.isArray(rulesOrOptions)
    ? { rules: rulesOrOptions, detectTables: true }
    : (rulesOrOptions ?? {});
  const detectTables = options.detectTables ?? true;
  // Tables are detected FIRST on the whole selection when enabled —
  // detectColumns would otherwise shred a table (each table column becomes a
  // reading column → column-major output). Normal editor sends disable this;
  // tables are inserted through the explicit table dialog instead.
  const { regions, remaining } = detectTables
    ? findTableRegions(frags, profile)
    : { regions: [], remaining: frags };
  const items: { y: number; blocks: Block[] }[] = regions.map(r => ({ y: r.yTop, blocks: r.blocks }));

  if (remaining.length > 0) {
    const sorted = [...regions].sort((a, b) => a.yTop - b.yTop);
    const gapOf = (y: number) => {
      let g = 0;
      for (const r of sorted) { if (y > r.yBottom) g++; else break; }
      return g;
    };
    const byGap = new Map<number, Fragment[]>();
    for (const fr of remaining) {
      const g = gapOf(fr.y);
      (byGap.get(g) ?? byGap.set(g, []).get(g)!).push(fr);
    }
    for (const segFrags of byGap.values()) {
      const blks = proseBlocks(segFrags, profile, detectTables);
      if (blks.length) items.push({ y: Math.min(...segFrags.map(f => f.y)), blocks: blks });
    }
  }

  items.sort((a, b) => a.y - b.y);
  const blocks = items.flatMap(it => it.blocks);
  return toTipTap(applyRules(blocks, options.rules ?? BUILTIN_RULES));
}

export { BUILTIN_RULES } from "./rules";
export type { Rule } from "./rules";
