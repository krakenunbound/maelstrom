import { describe, expect, it } from "vitest";
import { parseTableText } from "../tablePaste";

type Node = Record<string, any>;

function nodesOf(node: Node, type: string): Node[] {
  const found: Node[] = [];
  if (node.type === type) found.push(node);
  for (const child of node.content ?? []) found.push(...nodesOf(child, type));
  return found;
}

function textOf(node: Node): string {
  if (node.type === "text") return node.text;
  return (node.content ?? []).map(textOf).join("");
}

function textNodesOf(node: Node): Node[] {
  return nodesOf(node, "text");
}

describe("parseTableText", () => {
  it("parses tab-separated pasted text with a header row", () => {
    const parsed = parseTableText("Name\tValue\nStrength\t10\nDexterity\t12");
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(3);
    expect(parsed!.cols).toBe(2);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    expect(nodesOf(table, "tableHeader").map(textOf)).toEqual(["Name", "Value"]);
    expect(nodesOf(table, "tableCell").map(textOf)).toEqual(["Strength", "10", "Dexterity", "12"]);
  });

  it("folds wrapped continuation lines into the delimited row above", () => {
    // The user marks only the row starts with a pipe; the PDF wrapped the long
    // second column across lines. Those delimiter-less lines belong to the row.
    const parsed = parseTableText(
      [
        "Location | Damage Affects:",
        "Hand | Climb, Craft, Disable Device, Escape Artist, Forgery, Heal,",
        "Open Lock, Sleight of Hand, and Use Rope checks; attack",
        "rolls.",
        "Arm | Climb and Swim checks; attack rolls; Strength checks.",
      ].join("\n"),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(3);
    expect(parsed!.cols).toBe(2);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    const cells = nodesOf(table, "tableCell").map(textOf);
    expect(cells[0]).toBe("Hand");
    expect(cells[1]).toBe(
      "Climb, Craft, Disable Device, Escape Artist, Forgery, Heal, Open Lock, Sleight of Hand, and Use Rope checks; attack rolls.",
    );
    expect(cells[2]).toBe("Arm");
  });

  it("leaves text before the first delimited row as a paragraph", () => {
    const parsed = parseTableText(
      ["Some intro note.", "Name | Value", "Strength | 10"].join("\n"),
    );
    expect(parsed).not.toBeNull();
    const doc = { type: "doc", content: parsed!.content };
    expect(nodesOf(doc, "paragraph").map(textOf)).toContain("Some intro note.");
    expect(parsed!.cols).toBe(2);
  });

  it("honors colspan on a spanning super-header with a blank corner cell", () => {
    const parsed = parseTableText(
      [
        "<table>",
        '<tr><th></th><th colspan="2">Size of Equivalent Weapon</th></tr>',
        "<tr><th>Medium Weapon</th><th>Small</th><th>Large</th></tr>",
        "<tr><td>Club</td><td>Greatclub</td><td>Sap*</td></tr>",
        "</table>",
      ].join(""),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.cols).toBe(3);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    const superHeader = table.content[0] as Node;
    // the super-header row has a blank cell + a cell spanning the 2 size columns
    const spanning = (superHeader.content as Node[]).find((c) => c.attrs?.colspan === 2);
    expect(spanning).toBeDefined();
    expect(textOf(spanning!)).toBe("Size of Equivalent Weapon");
    // and the data row is a normal 3 cells, no false span
    const dataRow = table.content[2] as Node;
    expect((dataRow.content as Node[]).map(textOf)).toEqual(["Club", "Greatclub", "Sap*"]);
  });

  it("still spans a lone header cell across the full width (no explicit colspan)", () => {
    const parsed = parseTableText(
      [
        "<table>",
        "<tr><th>Banner</th></tr>",
        "<tr><th>A</th><th>B</th><th>C</th></tr>",
        "<tr><td>1</td><td>2</td><td>3</td></tr>",
        "</table>",
      ].join(""),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.cols).toBe(3);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    const banner = (table.content as Node[])[0].content[0] as Node;
    expect(banner.attrs?.colspan).toBe(3);
  });

  it("preserves empty cells inside tab-separated pasted rows", () => {
    const parsed = parseTableText([
      "Level\tSpecial\t0\t1st",
      "1st\tTurn or rebuke undead\t3\t1+1",
      "2nd\t\t4\t2+1",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(3);
    expect(parsed!.cols).toBe(4);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    const rows = nodesOf(table, "tableRow");
    expect(rows[2].content.map(textOf)).toEqual(["2nd", "", "4", "2+1"]);
  });

  it("converts superscript and subscript tags inside TSV cells to editor marks", () => {
    const parsed = parseTableText([
      "Disguise\tModifier",
      "Different gender<sup>1</sup>\t-2",
      "Formula H<sub>2</sub>O\t0",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    const rows = nodesOf(table, "tableRow");
    const genderNodes = textNodesOf(rows[1].content[0]);
    expect(genderNodes.map((node) => node.text)).toEqual(["Different gender", "1"]);
    expect(genderNodes[1].marks).toEqual([{ type: "superscript" }]);
    const formulaNodes = textNodesOf(rows[2].content[0]);
    expect(formulaNodes.map((node) => node.text)).toEqual(["Formula H", "2", "O"]);
    expect(formulaNodes[1].marks).toEqual([{ type: "subscript" }]);
  });

  it("parses multi-space columns and pads short rows", () => {
    const parsed = parseTableText("Roll  Result  Notes\n1  Poor\n2  Average  Common");
    expect(parsed).not.toBeNull();
    expect(parsed!.cols).toBe(3);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    const rows = nodesOf(table, "tableRow");
    expect(rows[1].content).toHaveLength(3);
    expect(textOf(rows[1].content[2])).toBe("");
  });

  it("keeps a caption paragraph before a pasted table", () => {
    const parsed = parseTableText("Table 1-1: Example\nKey\tValue\nA\tB");
    expect(parsed).not.toBeNull();
    expect(parsed!.content[0].type).toBe("paragraph");
    expect(textOf(parsed!.content[0])).toBe("Table 1-1: Example");
    expect(parsed!.content[1].type).toBe("table");
  });

  it("keeps Table OCR title and notes around TSV table output", () => {
    const parsed = parseTableText([
      "TABLE 3-3: THE BARBARIAN",
      "Level\tBase Attack Bonus\tFort Save\tSpecial",
      "1st\t+1\t+2\tFast movement, rage 1/day",
      "2nd\t+2\t+3\tUncanny dodge",
      "Note: copied from Table OCR",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(3);
    expect(parsed!.cols).toBe(4);
    expect(parsed!.content.map((node) => node.type)).toEqual(["paragraph", "table", "paragraph"]);
    expect(textOf(parsed!.content[0])).toBe("TABLE 3-3: THE BARBARIAN");
    expect(textOf(parsed!.content[2])).toBe("Note: copied from Table OCR");
  });

  it("parses raw HTML table output from Table OCR", () => {
    const parsed = parseTableText([
      "<p><strong>TABLE 3-3: THE BARBARIAN</strong></p>",
      "<table><thead><tr><th>Level</th><th>Special</th></tr></thead>",
      "<tbody><tr><td>1st</td><td>Fast movement</td></tr></tbody></table>",
      "<p>Note: local OCR output</p>",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(2);
    expect(parsed!.cols).toBe(2);
    expect(parsed!.content.map((node) => node.type)).toEqual(["paragraph", "table", "paragraph"]);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    expect(nodesOf(table, "tableHeader").map(textOf)).toEqual(["Level", "Special"]);
    expect(nodesOf(table, "tableCell").map(textOf)).toEqual(["1st", "Fast movement"]);
  });

  it("preserves superscript tags from raw HTML table cells", () => {
    const parsed = parseTableText(
      "<table><tr><th>Name</th><th>Value</th></tr><tr><td>Age category<sup>1,2</sup></td><td>-2</td></tr></table>",
    );
    expect(parsed).not.toBeNull();
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    const bodyCells = nodesOf(table, "tableCell");
    const markedNodes = textNodesOf(bodyCells[0]);
    expect(markedNodes.map((node) => node.text)).toEqual(["Age category", "1,2"]);
    expect(markedNodes[1].marks).toEqual([{ type: "superscript" }]);
  });

  it("parses single-space copied tables with stacked headers", () => {
    const parsed = parseTableText([
      "Table 3-1: Base Save and Base Attack Bonuses",
      "Base Base Base Base Base",
      "Save Save Attack Attack Attack",
      "Class Bonus Bonus Bonus Bonus Bonus",
      "Level (Good) (Poor) (Good) (Average) (Poor)",
      "1st +2 +0 +1 +0 +0",
      "2nd +3 +0 +2 +1 +1",
      "3rd +3 +1 +3 +2 +1",
      "4th +4 +1 +4 +3 +2",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(5);
    expect(parsed!.cols).toBe(6);
    expect(textOf(parsed!.content[0])).toBe("Table 3-1: Base Save and Base Attack Bonuses");
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    expect(nodesOf(table, "tableHeader").map(textOf)).toEqual([
      "Class Level",
      "Base Save Bonus (Good)",
      "Base Save Bonus (Poor)",
      "Base Attack Bonus (Good)",
      "Base Attack Bonus (Average)",
      "Base Attack Bonus (Poor)",
    ]);
    expect(nodesOf(table, "tableCell").slice(0, 6).map(textOf)).toEqual([
      "1st",
      "+2",
      "+0",
      "+1",
      "+0",
      "+0",
    ]);
  });

  it("parses PDF column-major copies where each table column is stacked", () => {
    const parsed = parseTableText([
      "HD Type",
      "d4",
      "d6",
      "d8",
      "d10",
      "d12",
      "Class",
      "Sorcerer, wizard",
      "Bard, rogue",
      "Cleric, druid, monk, ranger",
      "Fighter, paladin",
      "Barbarian",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(6);
    expect(parsed!.cols).toBe(2);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    expect(nodesOf(table, "tableHeader").map(textOf)).toEqual(["HD Type", "Class"]);
    expect(nodesOf(table, "tableCell").map(textOf)).toEqual([
      "d4",
      "Sorcerer, wizard",
      "d6",
      "Bard, rogue",
      "d8",
      "Cleric, druid, monk, ranger",
      "d10",
      "Fighter, paladin",
      "d12",
      "Barbarian",
    ]);
  });

  it("parses stacked Level class tables as full-width tables instead of two giant columns", () => {
    const levels = [
      "1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th",
      "11th", "12th", "13th", "14th", "15th", "16th", "17th", "18th", "19th", "20th",
    ];
    const baseAttack = [
      "+1", "+2", "+3", "+4", "+5", "+6/+1", "+7/+2", "+8/+3", "+9/+4", "+10/+5",
      "+11/+6/+1", "+12/+7/+2", "+13/+8/+3", "+14/+9/+4", "+15/+10/+5",
      "+16/+11/+6/+1", "+17/+12/+7/+2", "+18/+13/+8/+3", "+19/+14/+9/+4",
      "+20/+15/+10/+5",
    ];
    const fort = [
      "+2", "+3", "+3", "+4", "+4", "+5", "+5", "+6", "+6", "+7",
      "+7", "+8", "+8", "+9", "+9", "+10", "+10", "+11", "+11", "+12",
    ];
    const ref = [
      "+0", "+0", "+1", "+1", "+1", "+2", "+2", "+2", "+3", "+3",
      "+3", "+4", "+4", "+4", "+5", "+5", "+5", "+6", "+6", "+6",
    ];
    const will = [...ref];
    const special = [
      "Fast movement, illiteracy, rage 1/day",
      "Uncanny dodge",
      "Trap sense +1",
      "Rage 2/day",
      "Improved uncanny dodge",
      "Trap sense +2",
      "Damage reduction 1/—",
      "Rage 3/day",
      "Trap sense +3",
      "Damage reduction 2/—",
      "Greater rage",
      "Rage 4/day, trap sense +4",
      "Damage reduction 3/—",
      "Indomitable will",
      "Trap sense +5",
      "Damage reduction 4/—, rage 5/day",
      "Tireless rage",
      "Trap sense +6",
      "Damage reduction 5/—",
      "Mighty rage, rage 6/day",
    ];
    const parsed = parseTableText([
      "Table 3-3: The Barbarian",
      "Level",
      ...levels,
      "Base",
      "Attack",
      "Bonus",
      ...baseAttack,
      "Fort",
      "Save",
      ...fort,
      "Ref",
      "Save",
      ...ref,
      "Will",
      "Save",
      ...will,
      "Special",
      ...special,
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(21);
    expect(parsed!.cols).toBe(6);
    expect(textOf(parsed!.content[0])).toBe("Table 3-3: The Barbarian");
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    expect(nodesOf(table, "tableHeader").map(textOf)).toEqual([
      "Level",
      "Base Attack Bonus",
      "Fort Save",
      "Ref Save",
      "Will Save",
      "Special",
    ]);
    const rows = nodesOf(table, "tableRow");
    expect(rows[1].content.map(textOf)).toEqual([
      "1st",
      "+1",
      "+2",
      "+0",
      "+0",
      "Fast movement, illiteracy, rage 1/day",
    ]);
    expect(rows[20].content.map(textOf)).toEqual([
      "20th",
      "+20/+15/+10/+5",
      "+12",
      "+6",
      "+6",
      "Mighty rage, rage 6/day",
    ]);
  });

  it("parses mixed-order PDF column-block tables from extracted text", () => {
    const parsed = parseTableText([
      "Table 3–3: The Barbarian",
      "Base",
      "Level Attack Bonus",
      "1st +1",
      "2nd +2",
      "3rd +3",
      "4th +4",
      "5th +5",
      "6th +6/+1",
      "7th +7/+2",
      "8th +8/+3",
      "9th +9/+4",
      "10th +10/+5",
      "11th +11/+6/+1",
      "12th +12/+7/+2",
      "13th +13/+8/+3",
      "14th +14/+9/+4",
      "15th +15/+10/+5",
      "16th +16/+11/+6/+1",
      "17th +17/+12/+7/+2",
      "18th +18/+13/+8/+3",
      "19th +19/+14/+9/+4",
      "20th +20/+15/+10/+5",
      "Special",
      "Fast movement, illiteracy, rage 1/day",
      "Uncanny dodge",
      "Trap sense +1",
      "Rage 2/day",
      "Improved uncanny dodge",
      "Trap sense +2",
      "Damage reduction 1/—",
      "Rage 3/day",
      "Trap sense +3",
      "Damage reduction 2/—",
      "Greater rage",
      "Rage 4/day, trap sense +4",
      "Damage reduction 3/—",
      "Indomitable will",
      "Trap sense +5",
      "Damage reduction 4/—, rage 5/day",
      "Tireless rage",
      "Trap sense +6",
      "Damage reduction 5/—",
      "Mighty rage, rage 6/day",
      "Fort Ref Will",
      "Save Save Save",
      "+2 +0 +0",
      "+3 +0 +0",
      "+3 +1 +1",
      "+4 +1 +1",
      "+4 +1 +1",
      "+5 +2 +2",
      "+5 +2 +2",
      "+6 +2 +2",
      "+6 +3 +3",
      "+7 +3 +3",
      "+7 +3 +3",
      "+8 +4 +4",
      "+8 +4 +4",
      "+9 +4 +4",
      "+9 +5 +5",
      "+10 +5 +5",
      "+10 +5 +5",
      "+11 +6 +6",
      "+11 +6 +6",
      "+12 +6 +6",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(21);
    expect(parsed!.cols).toBe(6);
    expect(textOf(parsed!.content[0])).toBe("Table 3–3: The Barbarian");
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    expect(nodesOf(table, "tableHeader").map(textOf)).toEqual([
      "Level",
      "Base Attack Bonus",
      "Fort Save",
      "Ref Save",
      "Will Save",
      "Special",
    ]);
    const rows = nodesOf(table, "tableRow");
    expect(rows[1].content.map(textOf)).toEqual([
      "1st",
      "+1",
      "+2",
      "+0",
      "+0",
      "Fast movement, illiteracy, rage 1/day",
    ]);
    expect(rows[20].content.map(textOf)).toEqual([
      "20th",
      "+20/+15/+10/+5",
      "+12",
      "+6",
      "+6",
      "Mighty rage, rage 6/day",
    ]);
  });

  it("uses row counts and block structure instead of table-specific labels", () => {
    const parsed = parseTableText([
      "Attack",
      "Tier Bonus",
      "Novice +1",
      "Expert +3",
      "Master +6",
      "Notes",
      "Learns one stance",
      "May reroll a failed check",
      "Acts before ordinary guards",
      "Armor Shield",
      "Defense Defense",
      "+0 +1",
      "+2 +2",
      "+4 +3",
    ].join("\n"));
    expect(parsed).not.toBeNull();
    expect(parsed!.rows).toBe(4);
    expect(parsed!.cols).toBe(5);
    const table = nodesOf({ type: "doc", content: parsed!.content }, "table")[0];
    expect(nodesOf(table, "tableHeader").map(textOf)).toEqual([
      "Tier",
      "Attack Bonus",
      "Armor Defense",
      "Shield Defense",
      "Notes",
    ]);
    const rows = nodesOf(table, "tableRow");
    expect(rows[2].content.map(textOf)).toEqual([
      "Expert",
      "+3",
      "+2",
      "+2",
      "May reroll a failed check",
    ]);
  });

  it("does not turn wrapped prose lines into a column-major table", () => {
    const parsed = parseTableText([
      "A character with a low Intelligence",
      "mispronounces and misuses",
      "words, has trouble following directions,",
      "or fails to get the joke.",
      "A character with a high Wisdom score",
      "may be sensible, serene, alert, or centered.",
      "A character with high Wisdom but low Charisma",
      "knows enough to speak carefully.",
    ].join("\n"));
    expect(parsed).toBeNull();
  });

  it("rejects one-column text", () => {
    expect(parseTableText("just one column\nstill one column")).toBeNull();
  });
});
