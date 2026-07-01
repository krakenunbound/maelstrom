import { describe, it, expect } from "vitest";
import { assembleParagraphs } from "../paragraphs";
import { assembleLines } from "../lines";
import type { Fragment } from "../types";

const f = (x: number, y: number, text: string): Fragment =>
  ({ text, font: "Body", size: 9, x, y, width: text.length * 4.5, height: 9 });

describe("assembleParagraphs", () => {
  it("merges consecutive lines into one paragraph", () => {
    const lines = assembleLines([f(50, 100, "one two"), f(50, 111, "three four")]);
    const paras = assembleParagraphs(lines, 50);
    expect(paras.length).toBe(1);
    expect(paras[0].text).toBe("one two three four");
  });
  it("starts a new paragraph on first-line indent", () => {
    const lines = assembleLines([f(50, 100, "ends here."), f(62, 111, "New para starts")]);
    expect(assembleParagraphs(lines, 50).length).toBe(2);
  });
  it("relaxed mode merges image-wrapped prose lines that shift right", () => {
    const lines = assembleLines([
      f(50, 100, "Adventurers: A dwarven"),
      f(139, 111, "adventurer may be motivated"),
      f(126, 122, "by crusading zeal, a love of"),
      f(145, 133, "excitement, or simple greed. As"),
      f(117, 144, "long as his accomplishments"),
      f(132, 155, "bring honor to his clan."),
    ]);
    const paras = assembleParagraphs(lines, 50, { relaxedIndentBreaks: true });
    expect(paras).toHaveLength(1);
    expect(paras[0].text).toBe(
      "Adventurers: A dwarven adventurer may be motivated by crusading zeal, a love of excitement, or simple greed. As long as his accomplishments bring honor to his clan.",
    );
  });
  it("relaxed mode still splits a clear first-line paragraph indent", () => {
    const lines = assembleLines([f(50, 100, "ends here."), f(62, 111, "New para starts")]);
    expect(assembleParagraphs(lines, 50, { relaxedIndentBreaks: true }).length).toBe(2);
  });
  it("relaxed mode splits standalone indented label lines even after wrapped prose", () => {
    const lines = assembleLines([
      f(50, 100, "A high Constitution lets a barbarian rage longer (and"),
      f(50, 111, "live longer, because it gives him more hit points) class"),
      f(78, 122, "Alignment: Any nonlawful."),
      f(78, 133, "Hit Die: d12."),
      f(50, 160, "The barbarian's class skills are Climb and Jump."),
      f(78, 171, "Skill Points at 1st Level: (4 + Int modifier) x 4."),
      f(78, 182, "Skill Points at Each Additional Level: 4 + Int modifier."),
    ]);
    const paras = assembleParagraphs(lines, 50, { relaxedIndentBreaks: true });
    expect(paras.map((p) => p.text)).toEqual([
      "A high Constitution lets a barbarian rage longer (and live longer, because it gives him more hit points) class",
      "Alignment: Any nonlawful.",
      "Hit Die: d12.",
      "The barbarian's class skills are Climb and Jump.",
      "Skill Points at 1st Level: (4 + Int modifier) x 4.",
      "Skill Points at Each Additional Level: 4 + Int modifier.",
    ]);
    expect(paras.filter((p) => p.paragraphStyle === "indented-label").map((p) => p.text)).toEqual([
      "Alignment: Any nonlawful.",
      "Hit Die: d12.",
      "Skill Points at 1st Level: (4 + Int modifier) x 4.",
      "Skill Points at Each Additional Level: 4 + Int modifier.",
    ]);
  });
  it("relaxed mode keeps spell-list entries as separate paragraphs while preserving wrapped descriptions", () => {
    const lines = assembleLines([
      f(50, 100, "Command Plants: Sway the actions of one or more plant creatures."),
      f(50, 111, "Cure Moderate Wounds: Cures 2d8 damage +1/level (max +10)."),
      f(50, 122, "Darkvision: See 60 ft. in total darkness."),
      f(50, 133, "Diminish Plants: Reduces size or blights growth of normal plants."),
      f(50, 144, "Magic Fang, Greater: One natural weapon of subject creature gets"),
      f(72, 155, "+1/three caster levels on attack and damage rolls (max +5)."),
      f(50, 166, "Neutralize Poison: Immunizes subject against poison, detoxifies"),
      f(72, 177, "venom in or on subject."),
      f(50, 188, "Plant Growth: Grows vegetation, improves crops."),
      f(50, 199, "Reduce Animal: Shrinks one willing animal."),
    ]);
    const paras = assembleParagraphs(lines, 50, { relaxedIndentBreaks: true });
    expect(paras.map((p) => p.text)).toEqual([
      "Command Plants: Sway the actions of one or more plant creatures.",
      "Cure Moderate Wounds: Cures 2d8 damage +1/level (max +10).",
      "Darkvision: See 60 ft. in total darkness.",
      "Diminish Plants: Reduces size or blights growth of normal plants.",
      "Magic Fang, Greater: One natural weapon of subject creature gets +1/three caster levels on attack and damage rolls (max +5).",
      "Neutralize Poison: Immunizes subject against poison, detoxifies venom in or on subject.",
      "Plant Growth: Grows vegetation, improves crops.",
      "Reduce Animal: Shrinks one willing animal.",
    ]);
  });
  it("starts a new paragraph on a vertical gap", () => {
    const lines = assembleLines([f(50, 100, "para one"), f(50, 130, "para two")]);
    expect(assembleParagraphs(lines, 50).length).toBe(2);
  });
  it("de-hyphenates words broken across lines", () => {
    const lines = assembleLines([f(50, 100, "casts enchant-"), f(50, 111, "ment spells")]);
    expect(assembleParagraphs(lines, 50)[0].text).toBe("casts enchantment spells");
  });
  it("keeps the hyphen for capitalized compounds split across lines", () => {
    const lines = assembleLines([f(50, 100, "Mr. Smith-"), f(50, 111, "Jones arrived")]);
    expect(assembleParagraphs(lines, 50)[0].text).toBe("Mr. Smith- Jones arrived");
  });
  it("keeps normal leading together while splitting real paragraph gaps", () => {
    const lines = assembleLines([
      f(50, 100, "line one"), f(50, 111, "line two"), f(50, 122, "line three"),
      f(50, 152, "new paragraph"),
    ]);
    const paras = assembleParagraphs(lines, 50);
    expect(paras.length).toBe(2);
    expect(paras[0].text).toBe("line one line two line three");
  });
  it("keeps a wrapped sentence whose continuation starts with a number-period together", () => {
    // "...described in Chapter" wraps, the next line begins "3. The d20..." —
    // an ORDERED-looking start that is really mid-sentence prose. The marker
    // break must not fire here would-be data loss: groupLists would strip "3. ".
    const lines = assembleLines([
      f(50, 100, "described in Chapter"),
      f(50, 111, "3. The d20 governs all checks."),
    ]);
    const paras = assembleParagraphs(lines, 50);
    expect(paras.length).toBe(1);
    expect(paras[0].text).toBe("described in Chapter 3. The d20 governs all checks.");
  });
  it("keeps a wrapped sentence whose continuation starts with a bare number together", () => {
    const lines = assembleLines([
      f(50, 100, "described in Chapter"),
      f(50, 111, "3 The d20 governs all checks."),
    ]);
    const paras = assembleParagraphs(lines, 50);
    expect(paras.length).toBe(1);
    expect(paras[0].text).toBe("described in Chapter 3 The d20 governs all checks.");
  });
  it("splits bare numbered list entries before list grouping", () => {
    const lines = assembleLines([
      f(50, 100, "1 Obscuring Mist: Fog surrounds you."),
      f(50, 111, "2 Wind Wall: Deflects arrows, smaller creatures, and gases."),
      f(50, 122, "3 Gaseous Form: Subject becomes insubstantial and can fly slowly."),
      f(50, 133, "4 Air Walk: Subject treads on air as if solid (climb at 45-degree"),
      f(68, 144, "angle)."),
      f(50, 155, "5 Control Winds: Change wind direction and speed."),
    ]);
    const paras = assembleParagraphs(lines, 50);
    expect(paras.map((p) => p.text)).toEqual([
      "1 Obscuring Mist: Fog surrounds you.",
      "2 Wind Wall: Deflects arrows, smaller creatures, and gases.",
      "3 Gaseous Form: Subject becomes insubstantial and can fly slowly.",
      "4 Air Walk: Subject treads on air as if solid (climb at 45-degree",
      "angle).",
      "5 Control Winds: Change wind direction and speed.",
    ]);
  });
  it("keeps an em-dash wrapped line inside its paragraph (dash is not a break marker)", () => {
    const lines = assembleLines([
      f(50, 100, "your character can fail"),
      f(50, 111, "— often at the worst possible time."),
    ]);
    const paras = assembleParagraphs(lines, 50);
    expect(paras.length).toBe(1);
    expect(paras[0].text).toBe("your character can fail — often at the worst possible time.");
  });
  it("splits heading-to-body gaps even in two-line columns with mixed sizes", () => {
    const heading: Fragment = { text: "BARBARIAN", font: "Pterra", size: 24, x: 50, y: 100, width: 120, height: 24 };
    const body: Fragment = { text: "The barbarian rages.", font: "Body", size: 9, x: 50, y: 130, width: 90, height: 9 };
    const lines = assembleLines([heading, body]);
    expect(assembleParagraphs(lines, 50).length).toBe(2);
  });
  it("splits a heading from the body below it at NORMAL leading (font-size jump)", () => {
    // The bug from the first real paste: a section head sits one normal line
    // above its body (no big gap, no indent) and was absorbed into the
    // paragraph, rendering as plain inline text. The size jump must split it.
    const heading: Fragment = { text: "LINE OF SIGHT", font: "Pterra", size: 14, x: 50, y: 100, width: 110, height: 14 };
    const body: Fragment = { text: "Line of sight establishes whether.", font: "Body", size: 9, x: 50, y: 112, width: 150, height: 9 };
    const lines = assembleLines([heading, body]);
    const paras = assembleParagraphs(lines, 50);
    expect(paras.length).toBe(2);
    expect(paras[0].text).toBe("LINE OF SIGHT");
  });
  it("does NOT split a lone oversized initial (drop cap) from its paragraph", () => {
    // A drop cap is a 1-char oversized line; classify merges it into the first
    // word, so the size-jump split must skip it or it becomes a 1-letter heading.
    const cap: Fragment = { text: "T", font: "Pterra", size: 22, x: 50, y: 100, width: 18, height: 22 };
    const body: Fragment = { text: "he barbarian rages onward.", font: "Body", size: 9, x: 50, y: 115, width: 120, height: 9 };
    const lines = assembleLines([cap, body]);
    expect(assembleParagraphs(lines, 50).length).toBe(1);
  });
});
