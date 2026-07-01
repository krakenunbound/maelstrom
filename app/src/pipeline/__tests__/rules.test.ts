import { describe, it, expect } from "vitest";
import { applyRules, BUILTIN_RULES, type Rule } from "../rules";
import type { Block } from "../types";

const p = (text: string): Block => ({ type: "paragraph", spans: [{ text }] });

describe("applyRules", () => {
  it("bolds a run-in head before a colon (built-in rule)", () => {
    const [b] = applyRules([p("Relations: Half-elves do well among both.")], BUILTIN_RULES);
    if (b.type !== "paragraph") throw new Error();
    expect(b.spans[0]).toEqual({ text: "Relations:", bold: true });
    expect(b.spans[1].text).toBe(" Half-elves do well among both.");
  });

  it("does not bold when the phrase is too long", () => {
    const long = "This whole sentence is way too long to be a run-in head and then some more: x";
    const [b] = applyRules([p(long)], BUILTIN_RULES);
    if (b.type !== "paragraph") throw new Error();
    expect(b.spans[0].bold).toBeUndefined();
  });

  it("does not re-bold an already-bold head", () => {
    const block: Block = { type: "paragraph", spans: [
      { text: "Relations:", bold: true }, { text: " rest" }] };
    const [b] = applyRules([block], BUILTIN_RULES);
    if (b.type !== "paragraph") throw new Error();
    expect(b.spans.length).toBe(2);
  });

  it("strips matching junk lines", () => {
    const rule: Rule = { name: "page nums", match: "^\\d{1,3}$", scope: "paragraph", action: { strip: true } };
    expect(applyRules([p("117"), p("Real text")], [rule]).length).toBe(1);
  });

  it("promotes matching lines to headings", () => {
    const rule: Rule = { name: "caption", match: "^Table \\d+", scope: "paragraph", action: { heading: 4 } };
    const [b] = applyRules([p("Table 4–2: Skills")], [rule]);
    expect(b.type).toBe("heading");
  });

  it("does not apply paragraph-start rules to headings", () => {
    const heading: Block = { type: "heading", level: 2, spans: [{ text: "Relations: a study" }] };
    const [b] = applyRules([heading], BUILTIN_RULES);
    expect(b).toEqual(heading);
  });

  it("skips rules with invalid regexes without throwing", () => {
    const bad: Rule = { name: "bad", match: "([unclosed", scope: "paragraph", action: { bold: "$1" } };
    const good: Rule = { name: "folio", match: "^\\d{1,3}$", scope: "paragraph", action: { strip: true } };
    const out = applyRules([p("117"), p("Real text")], [bad, good]);
    expect(out.length).toBe(1);
    expect(out[0]).toEqual(p("Real text"));
  });

  it("applies bold rules inside list items", () => {
    const list: Block = { type: "bulletList", items: [[{ text: "Medium: no bonuses" }]] };
    const [b] = applyRules([list], BUILTIN_RULES);
    if (b.type !== "bulletList") throw new Error();
    expect(b.items[0]).toEqual([{ text: "Medium:", bold: true }, { text: " no bonuses" }]);
  });

  it("strips page folios via BUILTIN_RULES", () => {
    const out = applyRules([p("117"), p("Real text")], BUILTIN_RULES);
    expect(out.length).toBe(1);
    expect(out[0]).toEqual(p("Real text"));
  });

  it("bolds full table captions via BUILTIN_RULES", () => {
    const [b] = applyRules([p("Table 3–3: The Barbarian")], BUILTIN_RULES);
    if (b.type !== "paragraph") throw new Error();
    expect(b.spans).toEqual([{ text: "Table 3–3: The Barbarian", bold: true }]);
  });

  it("styles the captured occurrence at the match position, not an earlier duplicate", () => {
    const rule: Rule = { name: "x", match: "see (Chapter \\d+)", scope: "paragraph",
      action: { italic: "$1" } };
    const [b] = applyRules([p("Chapter 3 rules apply; see Chapter 3 for details")], [rule]);
    if (b.type !== "paragraph") throw new Error();
    expect(b.spans).toEqual([
      { text: "Chapter 3 rules apply; see " },
      { text: "Chapter 3", italic: true },
      { text: " for details" },
    ]);
  });

  it("folio strip does not strip headings (paragraph-start scope)", () => {
    const heading: Block = { type: "heading", level: 2, spans: [{ text: "42" }] };
    const out = applyRules([heading, p("42")], BUILTIN_RULES);
    expect(out).toEqual([heading]);
  });

  it("skips rules with enabled: false", () => {
    const disabled: Rule = { ...BUILTIN_RULES[0], enabled: false };
    const block = p("Relations: rest");
    const [b] = applyRules([block], [disabled]);
    expect(b).toEqual(p("Relations: rest"));
  });

  it("styles a range crossing span boundaries, preserving existing styles", () => {
    const rule: Rule = { name: "mid", match: "(x Relations)", scope: "paragraph",
      action: { bold: "$1" } };
    const block: Block = { type: "paragraph", spans: [
      { text: "Pre " }, { text: "x", sup: true }, { text: " Relations: stuff" }] };
    const [b] = applyRules([block], [rule]);
    if (b.type !== "paragraph") throw new Error();
    expect(b.spans).toEqual([
      { text: "Pre " },
      { text: "x", sup: true, bold: true },
      { text: " Relations", bold: true },
      { text: ": stuff" },
    ]);
  });
});
