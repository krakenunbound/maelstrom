import { describe, it, expect } from "vitest";
import { assembleLines, lineText } from "../lines";
import type { Fragment } from "../types";

const f = (x: number, y: number, text: string, size = 9): Fragment =>
  ({ text, font: "Body", size, x, y, width: text.length * size * 0.5, height: size });

describe("assembleLines", () => {
  it("groups fragments on the same baseline into one line, in x order", () => {
    const lines = assembleLines([f(100, 50, "world"), f(50, 50.8, "Hello")]);
    expect(lines.length).toBe(1);
    expect(lineText(lines[0])).toBe("Hello world");
  });
  it("separates different baselines", () => {
    const lines = assembleLines([f(50, 50, "a"), f(50, 62, "b")]);
    expect(lines.length).toBe(2);
  });
  it("inserts a space only when the x-gap is wide enough", () => {
    const a = f(50, 50, "en");
    const b: Fragment = { ...f(0, 50, "chant"), x: 50 + a.width + 0.3 };
    expect(lineText(assembleLines([a, b])[0])).toBe("enchant");
  });
  it("does not trim normal adjacent fragments that share a boundary letter", () => {
    const a: Fragment = { text: "the", font: "Body", size: 10, x: 50, y: 50, width: 15, height: 10 };
    const b: Fragment = { text: "earth", font: "Body", size: 10, x: 65.1, y: 50, width: 25, height: 10 };
    expect(lineText(assembleLines([a, b])[0])).toBe("theearth");
  });
  it("does not trim tiny kerning overlaps in normal fragmented text", () => {
    const a: Fragment = { text: "re", font: "Body", size: 10, x: 50, y: 50, width: 10, height: 10 };
    const b: Fragment = { text: "ed", font: "Body", size: 10, x: 59.6, y: 50, width: 10, height: 10 };
    expect(lineText(assembleLines([a, b])[0])).toBe("reed");
  });
  it("keeps a raised superscript fragment on its body line", () => {
    const body = f(50, 100, "20 ft.");           // size 9
    const sup = f(80, 96.5, "2", 5);             // small, raised 3.5pt
    const lines = assembleLines([body, sup]);
    expect(lines.length).toBe(1);
    expect(lineText(lines[0])).toBe("20 ft. 2");
  });
  it("keeps a lowered subscript fragment on its body line", () => {
    const body = f(50, 100, "H");
    const sub = f(59, 103, "2", 5);
    const lines = assembleLines([body, sub]);
    expect(lines.length).toBe(1);
  });
  it("does not merge genuinely separate small-font lines", () => {
    // two consecutive 5pt footnote lines ~7pt apart, no body line nearby
    const lines = assembleLines([f(50, 100, "note one", 5), f(50, 107, "note two", 5)]);
    expect(lines.length).toBe(2);
  });
  it("does not rescue equal-size lines even at close baselines", () => {
    // within rescue distance (4 <= 9*0.5) but same size: SMALL_RATIO must reject
    const lines = assembleLines([f(50, 100, "line one"), f(50, 104, "line two")]);
    expect(lines.length).toBe(2);
  });
  it("drops a decorative rule line of stretched single glyphs", () => {
    // DMG border-font rule: single p/q/q/r/s glyphs, each ~6x wider than its
    // 11.1pt size, on one baseline — would otherwise assemble into "pqqrs".
    const g = (x: number, ch: string, w: number): Fragment =>
      ({ text: ch, font: "IndecisionLines", size: 11.1, x, y: 460, width: w, height: 11.1 });
    const rule = [g(68, "p", 70.9), g(118, "q", 80.1), g(177, "q", 80.1), g(236, "r", 48.9), g(264, "s", 54.7)];
    const body = [f(72, 100, "real text"), f(72, 112, "more text")];
    const lines = assembleLines([...rule, ...body]);
    expect(lines.map(lineText)).toEqual(["real text", "more text"]);
  });
  it("drops a decorative rule emitted as one long stretched fragment", () => {
    // DMG p15: the rule is a single 7-char fragment "pqqqqrs", ~495pt wide at
    // 11.1pt — 6.4x per character. Too long for a single-glyph check, so the
    // test is the per-character advance, not total width or run length.
    const rule: Fragment = { text: "pqqqqrs", font: "IndecisionLines", size: 11.1, x: 70, y: 460, width: 495.1, height: 11.1 };
    const body = [f(72, 100, "real text")];
    const lines = assembleLines([rule, ...body]);
    expect(lines.map(lineText)).toEqual(["real text"]);
  });
  it("keeps a lone wide glyph that sits among normal words", () => {
    // a single stretched glyph is NOT dropped unless the WHOLE line is rules
    const wide: Fragment = { text: "—", font: "Body", size: 9, x: 80, y: 50, width: 30, height: 9 };
    const word = f(50, 50, "to");
    expect(assembleLines([word, wide]).length).toBe(1);
  });
  it("does not absorb the first body line into a large heading above it", () => {
    // DMG intro geometry: a 25pt "Introduction" heading with the first body
    // line (9.4pt) only ~10pt below. The body line is "small" relative to the
    // heading, but it sits a full line-height away — NOT a subscript. It must
    // stay its own line, or it renders as "...the gameIntroduction".
    const heading = f(170, 65, "Introduction", 25);
    const body = f(74, 75.4, "This is the game", 9.4);
    const lines = assembleLines([heading, body]);
    expect(lines.length).toBe(2);
    expect(lineText(lines[0])).toBe("Introduction");
    expect(lineText(lines[1])).toBe("This is the game");
  });
});
