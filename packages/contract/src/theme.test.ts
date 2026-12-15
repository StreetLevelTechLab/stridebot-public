// Single-source guard: every palette hex must exist in the web
// styles.css variables it mirrors (spec §7), so the two surfaces
// cannot drift apart silently.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chatBubbleColors, PALETTES, resolveTheme } from "./theme";

describe("shared palette <-> styles.css sync", () => {
  it("every token value appears in styles.css", () => {
    // Resolved from this file (packages/contract/src) so the test runs
    // identically from the web root and from mobile/.
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "../../../src/styles.css"), "utf8");
    for (const theme of ["dark", "light"] as const) {
      const p = PALETTES[theme];
      for (const [name, value] of Object.entries(p)) {
        if (name === "premiumGold") continue; // tier color in Home.tsx, not a css var
        expect(css.toLowerCase(), `${theme}.${name}=${value}`).toContain(value.toLowerCase());
      }
    }
  });

  it("resolveTheme honors explicit choice over system", () => {
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("chat bubbles derive from palette (spec §7)", () => {
    const c = chatBubbleColors(PALETTES.dark);
    expect(c.outgoingBg).toBe(PALETTES.dark.brand);
    expect(c.outgoingText).toBe(PALETTES.dark.brandInk);
    expect(c.incomingBg).toBe(PALETTES.dark.surface2);
    expect(c.action).toBe(PALETTES.dark.brandOnTint);
  });
});
