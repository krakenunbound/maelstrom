// Project persistence: a .pdfrc.json file capturing everything needed to
// resume a session — the source PDF path, the page the user was on, the
// editor document, and the user's rule set.
//
// The file is split in two halves:
//   1. Pure serialize/parse/validate logic (no Tauri) — unit-testable in node.
//   2. Tauri glue (app-managed project files + fs) — thin wrappers the App calls.

import { appDataDir, join } from "@tauri-apps/api/path";
import { exists, mkdir, readTextFile, remove, rename, writeTextFile } from "@tauri-apps/plugin-fs";
import type { Rule } from "./pipeline/rules";

// ---------------------------------------------------------------------------
// Pure logic
// ---------------------------------------------------------------------------

export interface ProjectFile {
  version: 1;
  /** Absolute path of the source PDF, or null if none was loaded. */
  pdfPath: string | null;
  /** 1-based page the PDF pane was showing. */
  currentPage: number;
  /** TipTap document JSON (editor.getJSON()). */
  editorJSON: Record<string, unknown>;
  rules: Rule[];
}

export interface ParsedProject {
  project: ProjectFile;
  /** Human-readable notes about rules that were dropped during parsing. */
  warnings: string[];
}

export interface ProjectListEntry {
  path: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  sortIndex?: number;
  /** Manual book-group override (set by dragging into a group). When absent,
   * the group is derived from the name via deriveProjectGroup. */
  group?: string;
}

/** Serialize a project snapshot to pretty-printed JSON (adds version: 1). */
export function serializeProject(p: Omit<ProjectFile, "version">): string {
  const file: ProjectFile = { version: 1, ...p };
  return JSON.stringify(file, null, 2);
}

/**
 * Validate a single rule value. Returns an error message, or null when the
 * value is a well-formed Rule (including a compilable regex). Shared by
 * parseProject and the RulesPanel editor.
 */
export function validateRule(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "rule must be a JSON object";
  }
  const r = value as Record<string, unknown>;
  if (typeof r.name !== "string" || r.name.trim() === "") {
    return '"name" must be a non-empty string';
  }
  if (typeof r.match !== "string") {
    return '"match" must be a string (JS regex source)';
  }
  try {
    new RegExp(r.match);
  } catch (err) {
    return `"match" is not a valid regex: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (r.scope !== "paragraph" && r.scope !== "paragraph-start") {
    return '"scope" must be "paragraph" or "paragraph-start"';
  }
  if (typeof r.action !== "object" || r.action === null || Array.isArray(r.action)) {
    return '"action" must be an object';
  }
  const a = r.action as Record<string, unknown>;
  if (a.bold !== undefined && typeof a.bold !== "string") {
    return '"action.bold" must be a capture-template string (e.g. "$1:")';
  }
  if (a.italic !== undefined && typeof a.italic !== "string") {
    return '"action.italic" must be a capture-template string';
  }
  if (a.heading !== undefined && ![1, 2, 3, 4].includes(a.heading as number)) {
    return '"action.heading" must be 1, 2, 3 or 4';
  }
  if (a.strip !== undefined && typeof a.strip !== "boolean") {
    return '"action.strip" must be a boolean';
  }
  if (a.bold === undefined && a.italic === undefined && a.heading === undefined && !a.strip) {
    return '"action" must set at least one of bold / italic / heading / strip';
  }
  if (r.enabled !== undefined && typeof r.enabled !== "boolean") {
    return '"enabled" must be a boolean';
  }
  return null;
}

/**
 * Parse and validate a project file. Throws a descriptive Error on anything
 * structurally wrong (bad JSON, wrong version, wrong field types). Individual
 * INVALID RULES are not fatal: they are dropped and reported in `warnings`,
 * so one bad user regex never blocks reopening a project.
 */
export function parseProject(text: string): ParsedProject {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Not a project file: malformed JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Not a project file: top level must be a JSON object");
  }
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) {
    throw new Error(
      `Unsupported project version ${JSON.stringify(o.version)} — this app reads version 1`,
    );
  }
  if (o.pdfPath !== null && typeof o.pdfPath !== "string") {
    throw new Error("Invalid project file: pdfPath must be a string or null");
  }
  if (
    typeof o.currentPage !== "number" ||
    !Number.isInteger(o.currentPage) ||
    o.currentPage < 1
  ) {
    throw new Error("Invalid project file: currentPage must be a positive integer");
  }
  if (typeof o.editorJSON !== "object" || o.editorJSON === null || Array.isArray(o.editorJSON)) {
    throw new Error("Invalid project file: editorJSON must be an object (TipTap doc)");
  }
  // TipTap v3's setContent silently falls back to an EMPTY doc on garbage
  // JSON (console.warn only) — a later save would then overwrite the user's
  // real content with nothing. Reject obviously-not-a-doc payloads up front.
  if ((o.editorJSON as Record<string, unknown>).type !== "doc") {
    throw new Error(
      'Invalid project file: editorJSON is not a TipTap document (expected type: "doc")',
    );
  }
  if (!Array.isArray(o.rules)) {
    throw new Error("Invalid project file: rules must be an array");
  }

  const warnings: string[] = [];
  const rules: Rule[] = [];
  o.rules.forEach((value, i) => {
    const err = validateRule(value);
    if (err === null) {
      rules.push(value as Rule);
      return;
    }
    const name =
      typeof value === "object" && value !== null && typeof (value as { name?: unknown }).name === "string"
        ? ` ("${(value as { name: string }).name}")`
        : "";
    warnings.push(`Dropped rule ${i + 1}${name}: ${err}`);
  });

  return {
    project: {
      version: 1,
      pdfPath: o.pdfPath as string | null,
      currentPage: o.currentPage,
      editorJSON: o.editorJSON as Record<string, unknown>,
      rules,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Tauri glue (managed project filesystem) — not exercised by unit tests
// ---------------------------------------------------------------------------

/** The canonical project-file suffix. */
export const PROJECT_EXT = ".pdfrc.json";
const BROWSER_PROJECT_PREFIX = "browser-local:";
const PROJECT_LIST_KEY = "maelstrom.projectList.v1";
const BOOKS_KEY = "maelstrom.books.v1";
const MANAGED_PROJECTS_DIR = "projects";

// ---------------------------------------------------------------------------
// Books — the top-level container ("Project"). A book groups chapter documents;
// it persists independently (in localStorage) so a book can exist with no
// chapters yet. A chapter's membership is its effectiveProjectGroup (the group
// override, else the name-derived group). Books are keyed by name (unique,
// case-insensitive).
// ---------------------------------------------------------------------------

export interface BookEntry {
  name: string;
  sortIndex: number;
}

export function sortBooks(books: BookEntry[]): BookEntry[] {
  return [...books].sort((a, b) => a.sortIndex - b.sortIndex || a.name.localeCompare(b.name));
}

/** Drop duplicate book names (case-insensitive), keeping the first occurrence. */
function dedupeBooks(books: BookEntry[]): BookEntry[] {
  const seen = new Set<string>();
  return books.filter((b) => {
    const key = b.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function listBooks(): BookEntry[] {
  const storage = projectListStorage();
  if (!storage) return [];
  try {
    const raw = JSON.parse(storage.getItem(BOOKS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    const books = raw.filter(
      (b): b is BookEntry =>
        typeof b === "object" && b !== null &&
        typeof (b as BookEntry).name === "string" &&
        typeof (b as BookEntry).sortIndex === "number",
    );
    return sortBooks(dedupeBooks(books));
  } catch {
    return [];
  }
}

function saveBooks(books: BookEntry[]): void {
  const storage = projectListStorage();
  if (!storage) return;
  storage.setItem(BOOKS_KEY, JSON.stringify(sortBooks(dedupeBooks(books))));
}

/** Add a book (no-op if a book with that name already exists). */
export function createBookEntry(name: string): BookEntry[] {
  const cleaned = sanitizeProjectName(name);
  const current = listBooks();
  if (current.some((b) => b.name.toLowerCase() === cleaned.toLowerCase())) return current;
  const maxSort = current.reduce((max, b) => Math.max(max, b.sortIndex), -1);
  const next = [...current, { name: cleaned, sortIndex: maxSort + 1 }];
  saveBooks(next);
  return sortBooks(next);
}

/** Remove a book from the list. Callers ensure it has no chapters first; this
 * never touches chapter documents. */
export function deleteBookEntry(name: string): BookEntry[] {
  const next = listBooks().filter((b) => b.name !== name);
  saveBooks(next);
  return next;
}

export function reorderBooks(orderedNames: string[]): BookEntry[] {
  const order = new Map(orderedNames.map((n, i) => [n, i]));
  const next = listBooks().map((b) => ({ ...b, sortIndex: order.get(b.name) ?? b.sortIndex }));
  saveBooks(next);
  return sortBooks(next);
}

/** Rename a book and re-file its chapters: every chapter whose effective group
 * was the old name gets an explicit group override to the new name. Returns
 * both updated lists. */
export function renameBookEntry(
  oldName: string,
  newName: string,
): { books: BookEntry[]; entries: ProjectListEntry[] } {
  const cleaned = sanitizeProjectName(newName);
  const books = dedupeBooks(listBooks().map((b) => (b.name === oldName ? { ...b, name: cleaned } : b)));
  saveBooks(books);
  const now = Date.now();
  const entries = listProjectEntries().map((e) =>
    effectiveProjectGroup(e) === oldName ? { ...e, group: cleaned, updatedAt: now } : e,
  );
  saveProjectEntries(entries);
  return { books: sortBooks(books), entries: sortProjectEntries(entries) };
}

/** Ensure every chapter's book exists in the books list (migration + sync).
 * New books are appended in first-seen order after any existing ones. */
export function ensureBooksForChapters(entries: ProjectListEntry[]): BookEntry[] {
  const current = listBooks();
  const have = new Set(current.map((b) => b.name.toLowerCase()));
  let maxSort = current.reduce((max, b) => Math.max(max, b.sortIndex), -1);
  const additions: BookEntry[] = [];
  for (const entry of entries) {
    const group = effectiveProjectGroup(entry);
    if (!have.has(group.toLowerCase())) {
      have.add(group.toLowerCase());
      additions.push({ name: group, sortIndex: ++maxSort });
    }
  }
  if (additions.length === 0) return sortBooks(current);
  const next = [...current, ...additions];
  saveBooks(next);
  return sortBooks(next);
}

/** Names of the chapters that belong to a book, in list order. */
export function chaptersInBook(entries: ProjectListEntry[], book: string): ProjectListEntry[] {
  return entries.filter((e) => effectiveProjectGroup(e) === book);
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function sanitizeProjectName(name: string): string {
  const cleaned = name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ");
  return cleaned === "" ? "Untitled" : cleaned;
}

export function createBrowserProjectPath(name: string): string {
  return `${BROWSER_PROJECT_PREFIX}${sanitizeProjectName(name)}${PROJECT_EXT}`;
}

function createUniqueBrowserProjectPath(name: string): string {
  const base = sanitizeProjectName(name);
  const storage = projectListStorage();
  let candidate = createBrowserProjectPath(base);
  let n = 2;
  while (storage?.getItem(candidate) !== null) {
    candidate = createBrowserProjectPath(`${base} ${n}`);
    n += 1;
  }
  return candidate;
}

export function isBrowserProjectPath(path: string): boolean {
  return path.startsWith(BROWSER_PROJECT_PREFIX);
}

export function projectNameFromPath(path: string): string {
  const withoutPrefix = isBrowserProjectPath(path) ? path.slice(BROWSER_PROJECT_PREFIX.length) : path;
  const base = withoutPrefix.split(/[\\/]/).pop() ?? withoutPrefix;
  return base.toLowerCase().endsWith(PROJECT_EXT)
    ? base.slice(0, -PROJECT_EXT.length)
    : base.replace(/\.[^.]+$/, "");
}

/**
 * Markers that separate a book's name from its chapter/section descriptor, so
 * the rail can group "Example Core Book Chapter One - ABILITIES",
 * "Example Core Book Introduction", and "Example Core Book - Index" all under the book
 * "Example Core Book". The EARLIEST marker in the name wins. A name with no marker
 * (e.g. "Example Sourcebook", "Untitled") is its own group.
 */
const GROUP_MARKERS = [
  " - ", " – ", " — ",
  " Chapter ", " Part ", " Appendix ",
  " Introduction", " ToC", " Index", " Glossary", " Level ",
  " Character Sheets", " General Guidelines",
];

/** Derive the book/group a project belongs to from its name (display-only —
 * not persisted). Pure so it is unit-testable. */
export function deriveProjectGroup(name: string): string {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  let cut = trimmed.length;
  for (const marker of GROUP_MARKERS) {
    const idx = lower.indexOf(marker.toLowerCase());
    if (idx > 0 && idx < cut) cut = idx;
  }
  return trimmed.slice(0, cut).trim() || trimmed;
}

/** The group a project actually belongs to: a manual override if set,
 * otherwise the group derived from its name. */
export function effectiveProjectGroup(entry: ProjectListEntry): string {
  const override = entry.group?.trim();
  return override ? override : deriveProjectGroup(entry.name);
}

/** The label to show for a project UNDER its group header: the name with the
 * group prefix and any leading separator stripped ("Example Core Book - Index" ->
 * "Index"). Falls back to the full name when nothing meaningful remains. */
export function projectLabelWithinGroup(name: string, group: string): string {
  const trimmed = name.trim();
  if (trimmed.length > group.length && trimmed.toLowerCase().startsWith(group.toLowerCase())) {
    const rest = trimmed.slice(group.length).replace(/^[\s\-–—:|]+/, "").trim();
    if (rest) return rest;
  }
  return trimmed;
}

function projectListStorage(): Storage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

export function listProjectEntries(): ProjectListEntry[] {
  const storage = projectListStorage();
  if (!storage) return [];
  try {
    const raw = JSON.parse(storage.getItem(PROJECT_LIST_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    const entries = raw
      .filter((entry): entry is ProjectListEntry => {
        if (typeof entry !== "object" || entry === null) return false;
        const value = entry as Record<string, unknown>;
        return (
          typeof value.path === "string" &&
          typeof value.name === "string" &&
          typeof value.updatedAt === "number"
        );
      })
      .map((entry) => ({
        ...entry,
        createdAt: typeof entry.createdAt === "number" ? entry.createdAt : entry.updatedAt,
        sortIndex: typeof entry.sortIndex === "number" ? entry.sortIndex : undefined,
      }));
    return sortProjectEntries(entries);
  } catch {
    return [];
  }
}

function saveProjectEntries(entries: ProjectListEntry[]): void {
  const storage = projectListStorage();
  if (!storage) return;
  storage.setItem(PROJECT_LIST_KEY, JSON.stringify(sortProjectEntries(entries)));
}

export function sortProjectEntries(entries: ProjectListEntry[]): ProjectListEntry[] {
  return [...entries].sort((a, b) => {
    const aHasSort = typeof a.sortIndex === "number";
    const bHasSort = typeof b.sortIndex === "number";
    if (aHasSort || bHasSort) {
      if (aHasSort && bHasSort && a.sortIndex !== b.sortIndex) return a.sortIndex! - b.sortIndex!;
      if (aHasSort !== bHasSort) return aHasSort ? -1 : 1;
    }
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.name.localeCompare(b.name);
  });
}

export function rememberProjectEntry(path: string, name = projectNameFromPath(path)): ProjectListEntry[] {
  const cleaned = sanitizeProjectName(name);
  const now = Date.now();
  const current = listProjectEntries();
  const existing = current.find((entry) => entry.path === path);
  const hasManualOrder = current.some((entry) => typeof entry.sortIndex === "number");
  const maxSort = current.reduce((max, entry) => Math.max(max, entry.sortIndex ?? -1), -1);
  const next = [
    ...current.filter((entry) => entry.path !== path),
    {
      path,
      name: cleaned,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      sortIndex: existing?.sortIndex ?? (hasManualOrder ? maxSort + 1 : undefined),
      group: existing?.group,
    },
  ];
  saveProjectEntries(next);
  return sortProjectEntries(next);
}

/** Set (or clear, with null/"") a project's manual book-group override. */
export function setProjectGroupEntry(path: string, group: string | null): ProjectListEntry[] {
  const cleaned = group?.trim() || undefined;
  const next = listProjectEntries().map((entry) =>
    entry.path === path ? { ...entry, group: cleaned, updatedAt: Date.now() } : entry,
  );
  saveProjectEntries(next);
  return sortProjectEntries(next);
}

/** Normalize the chapter list on startup so ordering is well-defined:
 *  - pin every chapter to an explicit book (derive once from the name if it has
 *    no stored group) so its book is permanent and a rename can't re-file it;
 *  - give EVERY chapter a clean sequential sortIndex in the current display
 *    order, eliminating the mixed has-index/no-index state that made new
 *    chapters jump out of order and reordering behave inconsistently.
 * Order-preserving (uses the already-sorted order as the new indices). */
export function materializeChapterGroups(): ProjectListEntry[] {
  const entries = listProjectEntries(); // already in display order
  const next = entries.map((e, i) => ({
    ...e,
    group: e.group && e.group.trim() ? e.group : deriveProjectGroup(e.name),
    sortIndex: i,
  }));
  saveProjectEntries(next);
  return sortProjectEntries(next);
}

export function renameProjectEntry(path: string, name: string): ProjectListEntry[] {
  const cleaned = sanitizeProjectName(name);
  const next = listProjectEntries().map((entry) =>
    entry.path === path ? { ...entry, name: cleaned, updatedAt: Date.now() } : entry,
  );
  saveProjectEntries(next);
  return sortProjectEntries(next);
}

export function removeProjectEntry(path: string): ProjectListEntry[] {
  const next = listProjectEntries().filter((entry) => entry.path !== path);
  saveProjectEntries(next);
  return sortProjectEntries(next);
}

export function reorderProjectEntries(orderedPaths: string[]): ProjectListEntry[] {
  const order = new Map(orderedPaths.map((path, index) => [path, index]));
  const next = listProjectEntries().map((entry) => ({
    ...entry,
    sortIndex: order.get(entry.path) ?? entry.sortIndex,
  }));
  saveProjectEntries(next);
  return sortProjectEntries(next);
}

async function managedProjectsDir(): Promise<string> {
  const dir = await join(await appDataDir(), MANAGED_PROJECTS_DIR);
  await mkdir(dir, { recursive: true }).catch(() => {});
  return dir;
}

function normalizePath(path: string): string {
  return path.replace(/\//g, "\\").toLowerCase();
}

export async function isManagedProjectPath(path: string): Promise<boolean> {
  if (isBrowserProjectPath(path)) return true;
  if (!isTauriRuntime()) return false;
  const dir = normalizePath(await managedProjectsDir());
  const target = normalizePath(path);
  return target === dir || target.startsWith(`${dir}\\`);
}

export async function createManagedProjectPath(name: string): Promise<string> {
  if (!isTauriRuntime()) return createUniqueBrowserProjectPath(name);
  const dir = await managedProjectsDir();
  const base = sanitizeProjectName(name);
  let candidate = await join(dir, `${base}${PROJECT_EXT}`);
  let n = 2;
  while (await exists(candidate)) {
    candidate = await join(dir, `${base} ${n}${PROJECT_EXT}`);
    n += 1;
  }
  return candidate;
}

export async function renameManagedProject(
  path: string,
  name: string,
): Promise<{ path: string; entries: ProjectListEntry[] }> {
  const cleaned = sanitizeProjectName(name);
  if (isBrowserProjectPath(path)) {
    const nextPath = createUniqueBrowserProjectPath(cleaned);
    const text = window.localStorage.getItem(path);
    if (text !== null) {
      window.localStorage.setItem(nextPath, text);
      window.localStorage.removeItem(path);
    }
    const current = listProjectEntries();
    const existing = current.find((entry) => entry.path === path);
    const entries = [
      {
        path: nextPath,
        name: cleaned,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        sortIndex: existing?.sortIndex,
        group: existing?.group, // keep the chapter in its book — never re-guess
      },
      ...current.filter((entry) => entry.path !== path && entry.path !== nextPath),
    ];
    saveProjectEntries(entries);
    return { path: nextPath, entries };
  }

  if (!(await isManagedProjectPath(path))) {
    return { path, entries: renameProjectEntry(path, cleaned) };
  }

  const dir = await managedProjectsDir();
  let nextPath = await join(dir, `${cleaned}${PROJECT_EXT}`);
  if (normalizePath(nextPath) !== normalizePath(path)) {
    let n = 2;
    while (await exists(nextPath)) {
      nextPath = await join(dir, `${cleaned} ${n}${PROJECT_EXT}`);
      n += 1;
    }
    await rename(path, nextPath);
  }
  const current = listProjectEntries();
  const existing = current.find((entry) => entry.path === path);
  const entries = [
    {
      path: nextPath,
      name: cleaned,
      createdAt: existing?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
      sortIndex: existing?.sortIndex,
      group: existing?.group, // keep the chapter in its book — never re-guess
    },
    ...current.filter((entry) => entry.path !== path && entry.path !== nextPath),
  ];
  saveProjectEntries(entries);
  return { path: nextPath, entries };
}

export async function deleteManagedProject(path: string): Promise<ProjectListEntry[]> {
  if (isBrowserProjectPath(path)) {
    window.localStorage.removeItem(path);
    return removeProjectEntry(path);
  }
  if (await isManagedProjectPath(path)) {
    await remove(path).catch(() => {});
  }
  return removeProjectEntry(path);
}

/**
 * Ensure a dialog-returned path carries the canonical `.pdfrc.json` suffix.
 * Native save dialogs don't reliably append compound extensions (Windows may
 * append just `.json`, or nothing). Strips a trailing `.pdfrc` first so
 * "proj.pdfrc" becomes "proj.pdfrc.json", not "proj.pdfrc.pdfrc.json".
 */
export function ensureProjectExtension(path: string): string {
  if (path.toLowerCase().endsWith(PROJECT_EXT)) return path;
  let base = path;
  if (base.toLowerCase().endsWith(".pdfrc")) base = base.slice(0, -".pdfrc".length);
  return base + PROJECT_EXT;
}

/** Write a project snapshot to a known path. */
export async function saveProjectTo(
  path: string,
  p: Omit<ProjectFile, "version">,
): Promise<void> {
  if (isBrowserProjectPath(path)) {
    window.localStorage.setItem(path, serializeProject(p));
    return;
  }
  await writeTextFile(path, serializeProject(p));
}

/** Create an internal "Untitled" project and write the snapshot there. */
export async function saveProjectAs(
  p: Omit<ProjectFile, "version">,
): Promise<string | null> {
  const path = await createManagedProjectPath("Untitled");
  await saveProjectTo(path, p);
  return path;
}

/** Open the most recent project from the sidebar list, if one exists. */
export async function openProject(): Promise<
  { path: string; project: ProjectFile; warnings: string[] } | null
> {
  const first = listProjectEntries()[0];
  return first ? openProjectFromPath(first.path) : null;
}

export async function openProjectFromPath(path: string): Promise<{
  path: string;
  project: ProjectFile;
  warnings: string[];
}> {
  const text = isBrowserProjectPath(path)
    ? window.localStorage.getItem(path)
    : await readTextFile(path);
  if (text === null) throw new Error(`Project not found: ${projectNameFromPath(path)}`);
  const { project, warnings } = parseProject(text);
  return { path, project, warnings };
}
