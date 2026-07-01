/** Theme bootstrap (Task 24).
 *
 * resolveInitialTheme is a pure function so the precedence rule (stored value
 * beats OS preference) is unit-testable. main.tsx calls applyTheme(
 * getInitialTheme()) BEFORE the first React render so a dark-mode user never
 * sees a light flash. This module has no import-time side effects.
 */

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "theme";

/** Stored choice wins when valid; otherwise follow the OS preference. */
export function resolveInitialTheme(stored: string | null, prefersDark: boolean): Theme {
  if (stored === "dark" || stored === "light") return stored;
  return prefersDark ? "dark" : "light";
}

/** Read localStorage + prefers-color-scheme and resolve. */
export function getInitialTheme(): Theme {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    // localStorage can throw (disabled storage) — fall through to OS pref.
  }
  return resolveInitialTheme(
    stored,
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
}

/** App.css keys its variable overrides off :root[data-theme="dark"]. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

/** Persist an explicit user choice (best-effort). */
export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Non-fatal: the theme still applies for this session.
  }
}
