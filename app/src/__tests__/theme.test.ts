import { describe, expect, it } from "vitest";
import { resolveInitialTheme } from "../theme";

describe("resolveInitialTheme", () => {
  it("uses a valid stored theme over the OS preference", () => {
    expect(resolveInitialTheme("dark", false)).toBe("dark");
    expect(resolveInitialTheme("light", true)).toBe("light");
  });

  it("falls back to the OS preference when nothing is stored", () => {
    expect(resolveInitialTheme(null, true)).toBe("dark");
    expect(resolveInitialTheme(null, false)).toBe("light");
  });

  it("ignores unrecognized stored values", () => {
    expect(resolveInitialTheme("solarized", true)).toBe("dark");
    expect(resolveInitialTheme("", false)).toBe("light");
  });
});
