import { describe, it, expect } from "vitest";
import { classifyParagraph } from "../classify";
import { assembleLines } from "../lines";
import { assembleParagraphs } from "../paragraphs";
import type { Fragment, FontProfile } from "../types";

const PROFILE: FontProfile = {
  bodyFont: "Celestia", bodySize: 9,
  headingSizes: [
    { font: "", size: 24, level: 1 }, { font: "", size: 18, level: 2 },
    { font: "", size: 12, level: 3 }, { font: "", size: 10, level: 4 }],
  tableFonts: ["Scala"],
};
const f = (x: number, y: number, text: string, font = "Celestia", size = 9): Fragment =>
  ({ text, font, size, x, y, width: text.length * size * 0.5, height: size });
const para = (frags: Fragment[]) =>
  assembleParagraphs(assembleLines(frags), Math.min(...frags.map(fr => fr.x)))[0];

describe("classifyParagraph", () => {
  it("marks bold and italic spans from font names", () => {
    const block = classifyParagraph(para([
      f(50, 100, "Relations:", "Celestia-Semibold"), f(95, 100, " they get along"),
    ]), PROFILE);
    expect(block).toEqual({ type: "paragraph", spans: [
      { text: "Relations:", bold: true }, { text: " they get along" }] });
  });
  it("promotes display-font lines to headings by size tier", () => {
    const block = classifyParagraph(para([f(50, 100, "BARBARIAN", "Pterra", 18)]), PROFILE);
    expect(block.type).toBe("heading");
    if (block.type === "heading") expect(block.level).toBe(2);
  });
  it("treats display text larger than all known tiers as H1", () => {
    const block = classifyParagraph(para([f(50, 100, "DUNGEONS", "Pterra", 30)]), PROFILE);
    expect(block.type).toBe("heading");
    if (block.type === "heading") expect(block.level).toBe(1);
  });
  it("detects superscript by small size + raised baseline", () => {
    const block = classifyParagraph(para([
      f(50, 100, "20 ft."), f(80, 96.5, "2", "Celestia", 5)]), PROFILE);
    if (block.type !== "paragraph") throw new Error("expected paragraph");
    expect(block.spans[1]).toEqual({ text: "2", sup: true });
  });
  it("detects subscript by small size + lowered baseline, with italic font", () => {
    const block = classifyParagraph(para([
      f(50, 100, "H"), f(55, 102, "2", "Celestia-Italic", 5), f(58, 100, "O")]), PROFILE);
    if (block.type !== "paragraph") throw new Error("expected paragraph");
    expect(block.spans).toEqual([
      { text: "H" }, { text: "2", italic: true, sub: true }, { text: "O" }]);
  });
  it("merges a drop cap into the first word", () => {
    const block = classifyParagraph(para([
      f(50, 100, "T", "Pterra", 24), f(64, 100, "he barbarian rages")]), PROFILE);
    if (block.type !== "paragraph") throw new Error("expected paragraph");
    expect(block.spans.map(s => s.text).join("")).toBe("The barbarian rages");
  });
  it("does not promote body-font text at slightly larger size to a heading", () => {
    // 10pt body font is within 2pt of the level-4 tier (10) but same family, not bold
    const block = classifyParagraph(para([f(50, 100, "A slightly larger lead paragraph.", "Celestia", 10)]), PROFILE);
    expect(block.type).toBe("paragraph");
  });
  it("joins lines of a paragraph with a space", () => {
    const block = classifyParagraph(para([
      f(50, 100, "first line"), f(50, 111, "second line")]), PROFILE);
    if (block.type !== "paragraph") throw new Error("expected paragraph");
    expect(block.spans).toEqual([{ text: "first line second line" }]);
  });
  it("de-hyphenates same-style words across lines at span level", () => {
    const block = classifyParagraph(para([
      f(50, 100, "casts enchant-"), f(50, 111, "ment spells")]), PROFILE);
    if (block.type !== "paragraph") throw new Error("expected paragraph");
    expect(block.spans).toEqual([{ text: "casts enchantment spells" }]);
  });
  it("keeps the hyphen when style changes across the line break", () => {
    const block = classifyParagraph(para([
      f(50, 100, "casts enchant-"), f(50, 111, "ment spells", "Celestia-Italic")]), PROFILE);
    if (block.type !== "paragraph") throw new Error("expected paragraph");
    expect(block.spans.map(s => s.text).join("|")).toBe("casts enchant-| ment spells");
  });
  it("inserts word-gap spaces between same-line fragments lacking explicit spaces", () => {
    const a = f(50, 100, "Benefit:", "Celestia-Semibold");
    const b = f(50 + a.width + 3, 100, "+4 Strength");
    const block = classifyParagraph(para([a, b]), PROFILE);
    if (block.type !== "paragraph") throw new Error("expected paragraph");
    expect(block.spans).toEqual([
      { text: "Benefit:", bold: true }, { text: " +4 Strength" }]);
  });
});
