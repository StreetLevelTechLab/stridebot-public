// Asset icon source chain + badge derivation (pure; port of the web
// AssetIcon fallbacks in src/components/AssetIcon.tsx):
// provider-supplied image first, then the pinned cryptocurrency-icons
// CDN (crypto only), then keyless logoapi.sh tickers, and finally a
// deterministic colored letter badge.
import { displaySymbol } from "./format";

// Pinned for stable CDN caching — 0.18.1 is the package's latest release.
export const ICON_CDN = "https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/svg/color";
export const LOGO_API = "https://logoapi.sh";

const BADGE_HUES = [212, 262, 330, 12, 32, 152, 172, 192, 282, 92];

/** Deterministic badge hue per symbol so a ticker always wears the same color. */
export function hueFor(symbol: string): number {
  const sym = symbol || "";
  let h = 0;
  for (let i = 0; i < sym.length; i++) h = (h * 31 + sym.charCodeAt(i)) >>> 0;
  return BADGE_HUES[h % BADGE_HUES.length];
}

/** HSL (web badge: `hsl(h 55% 42%)`) rendered as rgb for React Native. */
export function badgeColor(symbol: string): string {
  const h = (hueFor(symbol) % 360) / 360;
  const s = 0.55;
  const l = 0.42;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const rgb = [h + 1 / 3, h, h - 1 / 3].map((t) => Math.round(channel(t) * 255));
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

/** Badge letters: display symbol's first two characters (web parity). */
export function badgeLetters(symbol: string, assetType?: string | null): string {
  return displaySymbol(symbol, assetType).slice(0, 2) || "?";
}

/**
 * Ordered icon candidates (identical on every platform; the component
 * renders SVG via SvgUri on native and Image elsewhere).
 */
export function assetIconSources(
  symbol: string,
  assetType: string | null | undefined,
  icon: string | null | undefined,
): string[] {
  const sym = (symbol || "").trim();
  const isCrypto = (assetType ?? "crypto") === "crypto";
  const sources: string[] = [];
  if (icon) sources.push(icon);
  if (sym && isCrypto) sources.push(`${ICON_CDN}/${encodeURIComponent(sym.toLowerCase())}.svg`);
  if (sym) {
    const ticker = encodeURIComponent(sym.toUpperCase());
    sources.push(
      isCrypto
        ? `${LOGO_API}/crypto/${ticker}.svg?fallback=404`
        : `${LOGO_API}/ticker/${ticker}.svg?fallback=404`,
    );
  }
  return sources;
}
