import { describe, it, expect } from "vitest";
import { fragmentBbox, fragmentsForRects, rectIntersects, fragmentsInRect, fragmentsInRegionRect } from "../selection";
import type { Fragment } from "../../pipeline/types";

const frag = (over: Partial<Fragment> = {}): Fragment => ({
  text: "x",
  font: "00CelestiaAntiqua",
  size: 9,
  x: 100,
  y: 200, // baseline, top-down
  width: 50,
  height: 10,
  ...over,
});

describe("fragmentBbox", () => {
  it("derives the box from the baseline y: top = y - height, bottom = y", () => {
    expect(fragmentBbox(frag())).toEqual({ left: 100, top: 190, right: 150, bottom: 200 });
  });
});

describe("rectIntersects", () => {
  it("detects overlapping rects", () => {
    expect(
      rectIntersects(
        { left: 0, top: 0, right: 10, bottom: 10 },
        { left: 5, top: 5, right: 20, bottom: 20 },
      ),
    ).toBe(true);
  });

  it("rejects disjoint rects on either axis", () => {
    const a = { left: 0, top: 0, right: 10, bottom: 10 };
    expect(rectIntersects(a, { left: 11, top: 0, right: 20, bottom: 10 })).toBe(false);
    expect(rectIntersects(a, { left: 0, top: 11, right: 10, bottom: 20 })).toBe(false);
  });

  it("counts touching edges as intersecting", () => {
    const a = { left: 0, top: 0, right: 10, bottom: 10 };
    expect(rectIntersects(a, { left: 10, top: 0, right: 20, bottom: 10 })).toBe(true); // shared vertical edge
    expect(rectIntersects(a, { left: 0, top: 10, right: 10, bottom: 20 })).toBe(true); // shared horizontal edge
    expect(rectIntersects(a, { left: 10, top: 10, right: 20, bottom: 20 })).toBe(true); // shared corner
  });
});

describe("fragmentsInRect", () => {
  it("divides the CSS rect by scale before testing page-coord bboxes", () => {
    const inside = frag({ text: "in" }); // bbox 100..150 x 190..200 (page pts)
    const outside = frag({ text: "out", x: 500 });
    // CSS rect at 2x covering page area 90..160 x 180..210
    const cssRect = { left: 180, top: 360, right: 320, bottom: 420 };
    expect(fragmentsInRect([inside, outside], cssRect, 2)).toEqual([inside]);
  });

  it("hits a fragment whose bbox only touches the rect edge", () => {
    const f = frag(); // right edge at 150
    const cssRect = { left: 150, top: 195, right: 300, bottom: 300 };
    expect(fragmentsInRect([f], cssRect, 1)).toEqual([f]);
  });

  it("returns empty for empty input or non-positive scale", () => {
    const cssRect = { left: 0, top: 0, right: 1000, bottom: 1000 };
    expect(fragmentsInRect([], cssRect, 1)).toEqual([]);
    expect(fragmentsInRect([frag()], cssRect, 0)).toEqual([]);
  });
});

describe("fragmentsInRegionRect", () => {
  it("allows Alt-drag region selection to catch a line just above the drawn top edge", () => {
    const above = frag({ text: "above", y: 180 }); // bbox 170..180
    const inside = frag({ text: "inside", y: 220 }); // bbox 210..220
    const farAbove = frag({ text: "farAbove", y: 120 }); // bbox 110..120
    const cssRect = { left: 90, top: 200, right: 160, bottom: 230 };

    expect(fragmentsInRect([above, inside, farAbove], cssRect, 1)).toEqual([inside]);
    expect(fragmentsInRegionRect([above, inside, farAbove], cssRect, 1)).toEqual([above, inside]);
  });
});

describe("fragmentsForRects", () => {
  it("selects fragments whose bbox overlaps the live selection rect even when the center is outside", () => {
    const f = frag({ text: "edge", x: 100, y: 200, width: 50, height: 10 });
    const selRects = [{ left: 145, top: 190, right: 155, bottom: 200 }];
    expect(fragmentsForRects([f], selRects, { left: 0, top: 0 }, 1)).toEqual([f]);
  });

  it("accounts for the container offset and scale", () => {
    const f = frag({ text: "scaled", x: 100, y: 200, width: 50, height: 10 });
    const selRects = [{ left: 290, top: 380, right: 310, bottom: 400 }];
    expect(fragmentsForRects([f], selRects, { left: 100, top: 0 }, 2)).toEqual([f]);
  });
});
