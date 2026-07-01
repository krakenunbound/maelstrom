import type { Block, StyledSpan } from "./types";

export interface Rule {
  name: string;
  /** JS regex source, applied to plain paragraph text. User regexes run
   *  unsandboxed — this is a local tool, so a ReDoS only freezes the user's
   *  own session. Capture templates support `$1`–`$9`; a `$$` escape is
   *  not supported. */
  match: string;
  /** "paragraph-start" applies only to paragraph blocks (and list items);
   *  "paragraph" also applies to headings. */
  scope: "paragraph" | "paragraph-start";
  action: { bold?: string; italic?: string; heading?: 1 | 2 | 3 | 4; strip?: boolean };
  enabled?: boolean;        // default true
}

export const BUILTIN_RULES: Rule[] = [
  {
    name: "Bold run-in heads",
    match: "^([A-Z][A-Za-z0-9' \\-]{0,40}):",
    scope: "paragraph-start",
    action: { bold: "$1:" },
  },
  {
    name: "Strip page folios",
    match: "^\\d{1,3}$",
    scope: "paragraph-start", // never strip headings (e.g. a chapter number)
    action: { strip: true },
  },
  {
    name: "Table captions bold",
    match: "^(Table \\d+[–-]\\d+:.*)$",
    scope: "paragraph",
    action: { bold: "$1" },
  },
];

const text = (spans: StyledSpan[]) => spans.map(s => s.text).join("");

/** Compile enabled rules, silently dropping invalid regexes (UI surfaces validation). */
function compile(rules: Rule[]): { rule: Rule; re: RegExp }[] {
  const compiled: { rule: Rule; re: RegExp }[] = [];
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    try {
      compiled.push({ rule, re: new RegExp(rule.match) });
    } catch {
      // invalid user-authored regex — skip this rule, keep the rest
    }
  }
  return compiled;
}

/** Apply user rules to blocks. Rules win over automatic detection.
 *  Rules apply in array order; each rule sees the previous rule's output
 *  (e.g. a heading-promoting rule changes which scopes later rules match).
 *  A strip action short-circuits the remaining rules for that block. */
export function applyRules(blocks: Block[], rules: Rule[]): Block[] {
  const compiled = compile(rules);
  const out: Block[] = [];
  for (let block of blocks) {
    if (block.type === "bulletList" || block.type === "orderedList") {
      out.push({ ...block, items: block.items.map(item => applyToItem(item, compiled)) });
      continue;
    }
    let stripped = false;
    for (const { rule, re } of compiled) {
      if (block.type !== "paragraph" && block.type !== "heading") continue;
      if (rule.scope === "paragraph-start" && block.type !== "paragraph") continue;
      let b = block; // narrowed to paragraph | heading
      const m = re.exec(text(b.spans));
      if (!m) continue;
      if (rule.action.strip) { stripped = true; break; }
      if (rule.action.heading) b = { type: "heading", level: rule.action.heading, spans: b.spans };
      if (rule.action.bold) b = { ...b, spans: styleCapture(b.spans, m, rule.action.bold, "bold") };
      if (rule.action.italic) b = { ...b, spans: styleCapture(b.spans, m, rule.action.italic, "italic") };
      block = b;
    }
    if (!stripped) out.push(block);
  }
  return out;
}

/** Apply bold/italic rules to one list item's spans (strip/heading don't apply to items). */
function applyToItem(item: StyledSpan[], compiled: { rule: Rule; re: RegExp }[]): StyledSpan[] {
  let spans = item;
  for (const { rule, re } of compiled) {
    if (rule.action.strip || rule.action.heading) continue;
    const m = re.exec(text(spans));
    if (!m) continue;
    if (rule.action.bold) spans = styleCapture(spans, m, rule.action.bold, "bold");
    if (rule.action.italic) spans = styleCapture(spans, m, rule.action.italic, "italic");
  }
  return spans;
}

/** Apply a style to the part of the span list covered by the rule's capture template. */
function styleCapture(spans: StyledSpan[], m: RegExpExecArray, template: string,
    style: "bold" | "italic"): StyledSpan[] {
  const target = template.replace(/\$(\d)/g, (_, d) => m[Number(d)] ?? "");
  const full = text(spans);
  // anchor the search at the match index so an earlier duplicate of the
  // captured text isn't styled instead of the actual match
  const start = full.indexOf(target, m.index);
  if (start < 0) return spans;
  const end = start + target.length;
  // skip if the range is already styled
  let pos = 0; let already = true;
  for (const s of spans) {
    const sEnd = pos + s.text.length;
    if (sEnd > start && pos < end && !s[style]) already = false;
    pos = sEnd;
  }
  if (already) return spans;
  // split spans at [start, end) and set style
  const out: StyledSpan[] = [];
  pos = 0;
  for (const s of spans) {
    const sEnd = pos + s.text.length;
    const cutA = Math.max(start, pos), cutB = Math.min(end, sEnd);
    if (cutB <= cutA) { out.push(s); pos = sEnd; continue; }
    if (cutA > pos) out.push({ ...s, text: s.text.slice(0, cutA - pos) });
    out.push({ ...s, text: s.text.slice(cutA - pos, cutB - pos), [style]: true });
    if (cutB < sEnd) out.push({ ...s, text: s.text.slice(cutB - pos) });
    pos = sEnd;
  }
  return out.filter(s => s.text !== "");
}
