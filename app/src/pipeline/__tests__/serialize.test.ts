import { describe, it, expect } from "vitest";
import { toTipTap } from "../serialize";
import type { Block } from "../types";

describe("toTipTap scrub", () => {
  it("scrubs U+0000 from span text", () => {
    const nul = String.fromCharCode(0);
    const blocks: Block[] = [{ type: "paragraph", spans: [{ text: `a${nul}b` }] }];
    const doc = toTipTap(blocks);
    expect(doc.content[0].content[0].text).toBe("ab");
  });
});
