// Node env (vitest default) — serializeProject/parseProject/validateRule are
// pure logic. The Tauri dialog/fs glue in src/project.ts is not exercised
// here (the plugin modules import fine in node; their commands just aren't
// invoked).
import { describe, it, expect } from "vitest";
import {
  serializeProject,
  parseProject,
  validateRule,
  ensureProjectExtension,
  sortProjectEntries,
  deriveProjectGroup,
  projectLabelWithinGroup,
  effectiveProjectGroup,
  sortBooks,
  chaptersInBook,
} from "../project";
import type { BookEntry } from "../project";
import type { ProjectFile, ProjectListEntry } from "../project";
import { BUILTIN_RULES } from "../pipeline/rules";

const snapshot: Omit<ProjectFile, "version"> = {
  pdfPath: "C:/docs/handbook.pdf",
  currentPage: 42,
  editorJSON: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
  },
  rules: BUILTIN_RULES,
};

describe("serializeProject / parseProject", () => {
  it("round-trips a snapshot losslessly (version added, no warnings)", () => {
    const text = serializeProject(snapshot);
    const { project, warnings } = parseProject(text);
    expect(warnings).toEqual([]);
    expect(project).toEqual({ version: 1, ...snapshot });
  });

  it("rejects unsupported versions with a descriptive error", () => {
    const text = JSON.stringify({ version: 2, ...snapshot });
    expect(() => parseProject(text)).toThrow(/version 2/);
    expect(() => parseProject(JSON.stringify({ ...snapshot }))).toThrow(/version/);
  });

  it("rejects malformed JSON and malformed top-level shapes", () => {
    expect(() => parseProject("{not json")).toThrow(/malformed JSON/);
    expect(() => parseProject('"just a string"')).toThrow(/object/);
    expect(() => parseProject(JSON.stringify({ version: 1, ...snapshot, rules: "nope" }))).toThrow(
      /rules must be an array/,
    );
    expect(
      () => parseProject(JSON.stringify({ version: 1, ...snapshot, currentPage: 0 })),
    ).toThrow(/currentPage/);
  });

  it("rejects editorJSON that is not a TipTap doc (would silently become an empty doc)", () => {
    // TipTap v3 setContent falls back to an EMPTY document on garbage JSON
    // with only a console.warn — parseProject must catch this before the app
    // could persist that empty doc over the user's real content.
    const text = JSON.stringify({ version: 1, ...snapshot, editorJSON: { foo: 1 } });
    expect(() => parseProject(text)).toThrow(/editorJSON/);
    expect(() => parseProject(text)).toThrow(/"doc"/);
    // type present but wrong is rejected too
    expect(
      () => parseProject(JSON.stringify({ version: 1, ...snapshot, editorJSON: { type: "paragraph" } })),
    ).toThrow(/editorJSON/);
  });

  it("drops a rule with an invalid regex, with a warning naming it", () => {
    const text = serializeProject({
      ...snapshot,
      rules: [
        { name: "Broken regex", match: "([unclosed", scope: "paragraph", action: { strip: true } },
        ...BUILTIN_RULES,
      ],
    });
    const { project, warnings } = parseProject(text);
    expect(project.rules).toEqual(BUILTIN_RULES); // valid rules survive
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Broken regex/);
    expect(warnings[0]).toMatch(/regex/);
  });

  it("drops rules missing required fields, keeping the valid ones", () => {
    const text = serializeProject({
      ...snapshot,
      rules: [
        { name: "No action", match: "^x", scope: "paragraph" }, // missing action
        { match: "^y", scope: "paragraph", action: { strip: true } }, // missing name
        { name: "Bad scope", match: "^z", scope: "line", action: { strip: true } },
        BUILTIN_RULES[0],
      ] as unknown as ProjectFile["rules"],
    });
    const { project, warnings } = parseProject(text);
    expect(project.rules).toEqual([BUILTIN_RULES[0]]);
    expect(warnings).toHaveLength(3);
    expect(warnings.join("\n")).toMatch(/action/);
    expect(warnings.join("\n")).toMatch(/name/);
    expect(warnings.join("\n")).toMatch(/scope/);
  });
});

describe("ensureProjectExtension", () => {
  it("leaves a canonical path alone (case-insensitively)", () => {
    expect(ensureProjectExtension("C:\\p\\book.pdfrc.json")).toBe("C:\\p\\book.pdfrc.json");
    expect(ensureProjectExtension("C:\\p\\Book.PDFRC.JSON")).toBe("C:\\p\\Book.PDFRC.JSON");
  });

  it("appends the full suffix to a bare name", () => {
    expect(ensureProjectExtension("C:\\p\\book")).toBe("C:\\p\\book.pdfrc.json");
  });

  it("does not double the .pdfrc segment", () => {
    expect(ensureProjectExtension("C:\\p\\book.pdfrc")).toBe("C:\\p\\book.pdfrc.json");
  });

  it("completes other partial extensions", () => {
    expect(ensureProjectExtension("C:\\p\\book.json")).toBe("C:\\p\\book.json.pdfrc.json");
  });
});

describe("project list ordering", () => {
  const entry = (
    path: string,
    name: string,
    createdAt: number,
    sortIndex?: number,
  ): ProjectListEntry => ({
    path,
    name,
    createdAt,
    updatedAt: createdAt + 100,
    ...(sortIndex === undefined ? {} : { sortIndex }),
  });

  it("sorts by creation time by default", () => {
    const sorted = sortProjectEntries([
      entry("later", "Later", 300),
      entry("first", "First", 100),
      entry("middle", "Middle", 200),
    ]);
    expect(sorted.map((item) => item.path)).toEqual(["first", "middle", "later"]);
  });

  it("uses manual drag sortIndex before creation time", () => {
    const sorted = sortProjectEntries([
      entry("first", "First", 100, 2),
      entry("middle", "Middle", 200, 0),
      entry("later", "Later", 300, 1),
    ]);
    expect(sorted.map((item) => item.path)).toEqual(["middle", "later", "first"]);
  });
});

describe("deriveProjectGroup", () => {
  it("groups chapters, intros, and dashed sections under one book", () => {
    expect(deriveProjectGroup("Example Core Book Chapter One - ABILITIES")).toBe("Example Core Book");
    expect(deriveProjectGroup("Example Core Book Introduction")).toBe("Example Core Book");
    expect(deriveProjectGroup("Example Core Book - General Guidelines & Glossary")).toBe("Example Core Book");
    expect(deriveProjectGroup("Example Core Book - Index")).toBe("Example Core Book");
    expect(deriveProjectGroup("D&D 3.5e DMG ToC")).toBe("D&D 3.5e DMG");
    expect(deriveProjectGroup("D&D 3.5e DMG Chapter Two - USING THE RULES")).toBe("D&D 3.5e DMG");
    expect(deriveProjectGroup("D&D 3.5e Adventure Module - Wreck Ashore - Level 1")).toBe(
      "D&D 3.5e Adventure Module",
    );
  });

  it("makes a marker-less name its own group", () => {
    expect(deriveProjectGroup("Example Sourcebook")).toBe("Example Sourcebook");
    expect(deriveProjectGroup("Untitled")).toBe("Untitled");
  });
});

describe("effectiveProjectGroup", () => {
  const base = { path: "p", createdAt: 1, updatedAt: 1 };
  it("uses the manual override when set", () => {
    expect(effectiveProjectGroup({ ...base, name: "Example Sourcebook", group: "Example Core Book" }))
      .toBe("Example Core Book");
  });
  it("falls back to the derived group when no override", () => {
    expect(effectiveProjectGroup({ ...base, name: "D&D 3.5e DMG Introduction" })).toBe("D&D 3.5e DMG");
  });
  it("treats a blank override as no override", () => {
    expect(effectiveProjectGroup({ ...base, name: "D&D 3.5e DMG Introduction", group: "  " }))
      .toBe("D&D 3.5e DMG");
  });
});

describe("projectLabelWithinGroup", () => {
  it("strips the book prefix and leading separators", () => {
    expect(projectLabelWithinGroup("Example Core Book Chapter One - ABILITIES", "Example Core Book")).toBe(
      "Chapter One - ABILITIES",
    );
    expect(projectLabelWithinGroup("Example Core Book - Index", "Example Core Book")).toBe("Index");
    expect(projectLabelWithinGroup("Example Core Book Introduction", "Example Core Book")).toBe("Introduction");
  });

  it("returns the full name when nothing meaningful remains", () => {
    expect(projectLabelWithinGroup("Untitled", "Untitled")).toBe("Untitled");
    expect(projectLabelWithinGroup("Example Sourcebook", "Example Sourcebook")).toBe(
      "Example Sourcebook",
    );
  });
});

describe("books (pure helpers)", () => {
  const book = (name: string, sortIndex: number): BookEntry => ({ name, sortIndex });
  const entry = (path: string, name: string, group?: string): ProjectListEntry => ({
    path,
    name,
    createdAt: 1,
    updatedAt: 1,
    ...(group ? { group } : {}),
  });

  it("sorts books by sortIndex then name", () => {
    const sorted = sortBooks([book("DMG", 2), book("PHB", 1), book("Arcane", 1)]);
    expect(sorted.map((b) => b.name)).toEqual(["Arcane", "PHB", "DMG"]);
  });

  it("chaptersInBook matches by effective group (override or derived)", () => {
    const entries = [
      entry("a", "Example Core Book Chapter One - ABILITIES"),
      entry("b", "Example Core Book - Index"),
      entry("c", "D&D 3.5e DMG Introduction"),
      entry("d", "Example Sourcebook", "Example Core Book"), // override into PHB
    ];
    expect(chaptersInBook(entries, "Example Core Book").map((e) => e.path)).toEqual(["a", "b", "d"]);
    expect(chaptersInBook(entries, "D&D 3.5e DMG").map((e) => e.path)).toEqual(["c"]);
  });
});

describe("validateRule", () => {
  it("accepts every built-in rule and flags bad single rules", () => {
    for (const rule of BUILTIN_RULES) expect(validateRule(rule)).toBeNull();
    expect(validateRule(null)).toMatch(/object/);
    expect(validateRule({ name: "x", match: "(", scope: "paragraph", action: { strip: true } }))
      .toMatch(/regex/);
    expect(
      validateRule({ name: "x", match: "^a", scope: "paragraph", action: { heading: 5 } }),
    ).toMatch(/heading/);
    expect(
      validateRule({ name: "x", match: "^a", scope: "paragraph", action: {} }),
    ).toMatch(/at least one/);
  });
});
