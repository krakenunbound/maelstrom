// Word export. toDocx is a pure walker over TipTap doc JSON producing a
// docx Document — plain node environment, no DOM (the docx library is pure
// JS and Packer.toBuffer works in node).
//
// Verification strategy: structural assertions on the exported builder
// helpers (docxChildren / textRunOptions) BEFORE packing, then a pack to
// Buffer with a ZIP magic check, then a dependency-free inline unzip
// (node:zlib inflateRawSync + manual central-directory parse) to read
// word/document.xml and assert the actual OOXML output. Opening in real
// Word is part of the Task 23 demo, not these tests.
import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { Document, Packer, Paragraph, Table } from "docx";
import { toDocx, docxChildren, textRunOptions } from "../docx";

// Same fixture as the markdown test: heading + bold para + bulletList +
// table with a header row.
const doc = { type: "doc", content: [
  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Rage" }] },
  { type: "paragraph", content: [
    { type: "text", text: "Benefit:", marks: [{ type: "bold" }] },
    { type: "text", text: " +4 Strength." }] },
  { type: "bulletList", content: [
    { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Fast movement" }] }] }] },
  { type: "table", content: [
    { type: "tableRow", content: [
      { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Level" }] }] },
      { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "BAB" }] }] }] },
    { type: "tableRow", content: [
      { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "1st" }] }] },
      { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "+1" }] }] }] }] },
] };

/** Extract one file from a ZIP buffer. Minimal reader: find the central
 * directory record for `name` (reliable sizes live there, local headers may
 * defer to data descriptors), then inflate the local entry's data. */
function readZipEntry(buf: Buffer, name: string): string {
  const nameBytes = Buffer.from(name, "utf8");
  let cd = -1;
  // The name appears both in the local header and the central directory;
  // search from the end so we hit the central directory copy first, and
  // verify the 0x02014b50 signature 46 bytes before it.
  for (let idx = buf.lastIndexOf(nameBytes); idx !== -1; idx = buf.lastIndexOf(nameBytes, idx - 1)) {
    if (idx >= 46 && buf.readUInt32LE(idx - 46) === 0x02014b50) {
      cd = idx - 46;
      break;
    }
  }
  if (cd === -1) throw new Error(`zip entry not found: ${name}`);
  const method = buf.readUInt16LE(cd + 10); // 0 = stored, 8 = deflate
  const compSize = buf.readUInt32LE(cd + 20);
  const localOff = buf.readUInt32LE(cd + 42);
  if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error("bad local header");
  const nameLen = buf.readUInt16LE(localOff + 26);
  const extraLen = buf.readUInt16LE(localOff + 28);
  const dataStart = localOff + 30 + nameLen + extraLen;
  const data = buf.subarray(dataStart, dataStart + compSize);
  return (method === 0 ? data : inflateRawSync(data)).toString("utf8");
}

describe("textRunOptions", () => {
  it("maps TipTap marks to docx run properties (v9 casing: italics/superScript/subScript)", () => {
    expect(textRunOptions({ type: "text", text: "b", marks: [{ type: "bold" }] }))
      .toEqual({ text: "b", bold: true });
    expect(textRunOptions({ type: "text", text: "i", marks: [{ type: "italic" }] }))
      .toEqual({ text: "i", italics: true });
    expect(textRunOptions({ type: "text", text: "2", marks: [{ type: "superscript" }] }))
      .toEqual({ text: "2", superScript: true });
    expect(textRunOptions({ type: "text", text: "2", marks: [{ type: "subscript" }] }))
      .toEqual({ text: "2", subScript: true });
  });

  it("ignores unknown marks but keeps the text", () => {
    expect(textRunOptions({ type: "text", text: "x", marks: [{ type: "glow" }, { type: "bold" }] }))
      .toEqual({ text: "x", bold: true });
  });
});

describe("docxChildren", () => {
  it("builds Paragraphs and Tables from the fixture doc", () => {
    const children = docxChildren(doc);
    // heading + paragraph + 1 bullet item + table
    expect(children).toHaveLength(4);
    expect(children[0]).toBeInstanceOf(Paragraph);
    expect(children[1]).toBeInstanceOf(Paragraph);
    expect(children[2]).toBeInstanceOf(Paragraph);
    expect(children[3]).toBeInstanceOf(Table);
  });

  it("salvages text from unknown block nodes and skips empty ones", () => {
    const children = docxChildren({ type: "doc", content: [
      { type: "mysteryBlock", content: [{ type: "text", text: "saved" }] },
      { type: "mysteryEmpty" },
      { type: "paragraph", content: [] },
    ] });
    expect(children).toHaveLength(1);
    expect(children[0]).toBeInstanceOf(Paragraph);
  });

  it("wraps sidebar blocks with horizontal-rule paragraphs", () => {
    const children = docxChildren({ type: "doc", content: [
      { type: "sidebar", content: [
        { type: "paragraph", content: [{ type: "text", text: "Why a Revision?" }] },
      ] },
    ] });
    expect(children).toHaveLength(3);
    expect(children[0]).toBeInstanceOf(Paragraph);
    expect(children[1]).toBeInstanceOf(Paragraph);
    expect(children[2]).toBeInstanceOf(Paragraph);
  });
});

describe("toDocx", () => {
  it("returns a Document", () => {
    expect(toDocx(doc)).toBeInstanceOf(Document);
  });

  it("packs to a non-empty ZIP buffer (PK magic)", async () => {
    const buf = await Packer.toBuffer(toDocx(doc));
    expect(buf.length).toBeGreaterThan(0);
    expect(buf[0]).toBe(0x50); // P
    expect(buf[1]).toBe(0x4b); // K
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
  });

  it("emits the expected OOXML in word/document.xml", async () => {
    const buf = await Packer.toBuffer(toDocx(doc));
    const xml = readZipEntry(buf, "word/document.xml");
    expect(xml).toContain('w:val="Heading2"'); // heading level 2
    expect(xml).toContain("<w:b/>"); // bold run
    expect(xml).toContain("Benefit:");
    expect(xml).toContain("<w:tbl>"); // table
    expect(xml).toContain("Fast movement"); // bullet item text
    expect(xml).toContain("<w:numPr>"); // bullet uses numbering
    expect(xml).toMatch(/w:fill="D9D9D9"/); // header cell shading
    expect(xml).toContain('w:type="pct"'); // 100% table width
  });

  it("restarts ordered-list numbering per list instance (one reference each)", async () => {
    const d = { type: "doc", content: [
      { type: "orderedList", content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "A1" }] }] }] },
      { type: "paragraph", content: [{ type: "text", text: "between" }] },
      { type: "orderedList", content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "B1" }] }] }] },
    ] };
    const buf = await Packer.toBuffer(toDocx(d));
    const numbering = readZipEntry(buf, "word/numbering.xml");
    // Two separate concrete numbering instances → second list restarts at 1.
    const numIds = numbering.match(/<w:num w:numId=/g) ?? [];
    expect(numIds.length).toBeGreaterThanOrEqual(2);
    const xml = readZipEntry(buf, "word/document.xml");
    const refs = xml.match(/<w:numId w:val="(\d+)"\/>/g) ?? [];
    expect(new Set(refs).size).toBe(2); // the two lists point at different numIds
  });

  it("nests bullet levels", async () => {
    const d = { type: "doc", content: [
      { type: "bulletList", content: [
        { type: "listItem", content: [
          { type: "paragraph", content: [{ type: "text", text: "outer" }] },
          { type: "bulletList", content: [
            { type: "listItem", content: [
              { type: "paragraph", content: [{ type: "text", text: "inner" }] }] }] }] }] },
    ] };
    const buf = await Packer.toBuffer(toDocx(d));
    const xml = readZipEntry(buf, "word/document.xml");
    expect(xml).toContain('<w:ilvl w:val="0"/>');
    expect(xml).toContain('<w:ilvl w:val="1"/>');
  });

  it("emits sidebar text between thematic breaks", async () => {
    const d = { type: "doc", content: [
      { type: "sidebar", content: [
        { type: "paragraph", content: [{ type: "text", text: "Why a Revision?" }] },
      ] },
    ] };
    const xml = readZipEntry(await Packer.toBuffer(toDocx(d)), "word/document.xml");
    expect(xml).toContain("Why a Revision?");
    expect((xml.match(/<w:pBdr>/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("emits read-aloud text with shaded paragraphs", async () => {
    const d = { type: "doc", content: [
      { type: "readAloud", content: [
        { type: "paragraph", content: [{ type: "text", text: "The chamber smells of salt and smoke." }] },
      ] },
    ] };
    const xml = readZipEntry(await Packer.toBuffer(toDocx(d)), "word/document.xml");
    expect(xml).toContain("The chamber smells of salt and smoke.");
    expect(xml).toMatch(/w:fill="E4E6F1"/);
  });

  it("emits indented label paragraphs with paragraph indent", async () => {
    const d = { type: "doc", content: [
      {
        type: "paragraph",
        attrs: { paragraphStyle: "indented-label" },
        content: [{ type: "text", text: "Hit Die: d12." }],
      },
    ] };
    const xml = readZipEntry(await Packer.toBuffer(toDocx(d)), "word/document.xml");
    expect(xml).toContain("Hit Die: d12.");
    expect(xml).toContain('<w:ind w:left="360"/>');
  });

  it("packs an empty doc without throwing", async () => {
    const document = toDocx({ type: "doc" });
    expect(document).toBeInstanceOf(Document);
    const buf = await Packer.toBuffer(document);
    expect(buf.length).toBeGreaterThan(0);
    expect(docxChildren({ type: "doc", content: [] })).toEqual([]);
  });

  it("clamps list nesting deeper than OOXML's 9 levels instead of throwing", async () => {
    // Build a 12-deep bullet list: docx throws on bullet level > 9, and
    // level 9 itself has no defined marker formatting — deep nesting must
    // flatten to level 8, not abort the export.
    let inner: Record<string, unknown> = {
      type: "listItem",
      content: [{ type: "paragraph", content: [{ type: "text", text: "deepest" }] }],
    };
    for (let i = 0; i < 11; i++) {
      inner = {
        type: "listItem",
        content: [
          { type: "paragraph", content: [{ type: "text", text: `level ${11 - i}` }] },
          { type: "bulletList", content: [inner] },
        ],
      };
    }
    const deep = { type: "doc", content: [{ type: "bulletList", content: [inner] }] };
    const document = toDocx(deep);
    const buf = await Packer.toBuffer(document);
    const xml = readZipEntry(buf, "word/document.xml");
    expect(xml).toContain("deepest");
    expect(xml).toContain('<w:ilvl w:val="8"/>');
    expect(xml).not.toContain('<w:ilvl w:val="9"/>');
  });
});
