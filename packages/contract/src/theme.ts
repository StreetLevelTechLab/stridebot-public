// Shared theme tokens + pure resolution helpers (spec §7).
//
// Single source for the palette both surfaces consume: the web Mini App
// keys styles.css variables off the same values (kept in sync by this
// module's tests against styles.css hexes), and the Expo app reads the
// token objects directly. DOM/localStorage effects stay in the web
// app's theme.ts; Telegram chrome coloring is web-only.

export type ThemeChoice = "system" | "dark" | "light";
export type ResolvedTheme = "dark" | "light";

export const THEME_CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

/** Resolve a stored choice against the platform's dark preference. */
export function resolveTheme(choice: ThemeChoice, systemDark: boolean): ResolvedTheme {
  if (choice === "dark" || choice === "light") return choice;
  return systemDark ? "dark" : "light";
}

export interface Palette {
  brand: string;
  brandDark: string;
  brandInk: string;
  brandOnTint: string;
  bg: string;
  surface: string;
  surface2: string;
  text: string;
  hint: string;
  gain: string;
  loss: string;
  /** Premium gold (existing tier color) — badge/upsell only, per spec §7. */
  premiumGold: string;
}

// Values mirror src/styles.css custom properties exactly (spec §7 table).
export const PALETTES: Record<ResolvedTheme, Palette> = {
  dark: {
    brand: "#00c9a7",
    brandDark: "#00a88a",
    brandInk: "#05332c",
    brandOnTint: "#5eead4",
    bg: "#0c1618",
    surface: "#122024",
    surface2: "#1a2c30",
    text: "#e9f2f1",
    hint: "#8fa3a1",
    gain: "#34d399",
    loss: "#f87171",
    premiumGold: "#f59e0b",
  },
  light: {
    brand: "#00c9a7",
    brandDark: "#00a88a",
    brandInk: "#05332c",
    brandOnTint: "#006e5e",
    bg: "#f4f8f7",
    surface: "#ffffff",
    surface2: "#e9f0ef",
    text: "#10201e",
    hint: "#445855",
    gain: "#15803d",
    loss: "#b91c1c",
    premiumGold: "#f59e0b",
  },
};

// App backgrounds used for the web Telegram chrome (legacy export name).
export const THEME_COLORS: Record<ResolvedTheme, { bg: string; surface: string }> = {
  dark: { bg: PALETTES.dark.bg, surface: PALETTES.dark.surface },
  light: { bg: PALETTES.light.bg, surface: PALETTES.light.surface },
};

/** Chat bubble derivation (spec §7): outgoing solid brand, incoming surface-2. */
export function chatBubbleColors(palette: Palette): {
  outgoingBg: string;
  outgoingText: string;
  incomingBg: string;
  incomingText: string;
  meta: string;
  action: string;
} {
  return {
    outgoingBg: palette.brand,
    outgoingText: palette.brandInk,
    incomingBg: palette.surface2,
    incomingText: palette.text,
    meta: palette.hint,
    action: palette.brandOnTint,
  };
}
