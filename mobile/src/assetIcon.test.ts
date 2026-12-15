import { describe, expect, it } from "vitest";
import { assetIconSources, badgeColor, badgeLetters, hueFor, ICON_CDN, LOGO_API } from "./assetIcon";

describe("assetIconSources", () => {
  it("provider icon first, then CDN, then logoapi (web chain)", () => {
    expect(assetIconSources("BTC", "crypto", "https://provider/btc.png")).toEqual([
      "https://provider/btc.png",
      `${ICON_CDN}/btc.svg`,
      `${LOGO_API}/crypto/BTC.svg?fallback=404`,
    ]);
  });

  it("crypto without provider icon still gets CDN + logoapi", () => {
    expect(assetIconSources("eth", "crypto", null)).toEqual([
      `${ICON_CDN}/eth.svg`,
      `${LOGO_API}/crypto/ETH.svg?fallback=404`,
    ]);
  });

  it("stocks skip the crypto CDN and use the ticker logo service", () => {
    expect(assetIconSources("AAPL", "stock", null)).toEqual([`${LOGO_API}/ticker/AAPL.svg?fallback=404`]);
  });

  it("undefined assetType defaults to crypto (web default)", () => {
    expect(assetIconSources("SOL", undefined, undefined)[0]).toBe(`${ICON_CDN}/sol.svg`);
  });

  it("empty symbol yields no sources (badge only)", () => {
    expect(assetIconSources("", "crypto", null)).toEqual([]);
    expect(assetIconSources("  ", "crypto", null)).toEqual([]);
  });

  it("keeps SVG candidates for native SvgUri rendering", () => {
    expect(assetIconSources("BTC", "crypto", "https://provider/btc.png")).toEqual([
      "https://provider/btc.png",
      `${ICON_CDN}/btc.svg`,
      `${LOGO_API}/crypto/BTC.svg?fallback=404`,
    ]);
    expect(assetIconSources("BTC", "crypto", "https://provider/btc.svg")[0]).toBe("https://provider/btc.svg");
  });
});

describe("badgeColor / hueFor", () => {
  it("is deterministic per symbol", () => {
    expect(badgeColor("BTC")).toBe(badgeColor("BTC"));
    expect(hueFor("BTC")).toBe(hueFor("BTC"));
  });

  it("renders an rgb() color (RN has no hsl badge parity issue)", () => {
    expect(badgeColor("BTC")).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
  });

  it("differs across common symbols", () => {
    const colors = new Set(["BTC", "ETH", "USDT", "AAPL", "SOL"].map(badgeColor));
    expect(colors.size).toBeGreaterThan(1);
  });
});

describe("badgeLetters", () => {
  it("takes the first two display characters", () => {
    expect(badgeLetters("BTC", "crypto")).toBe("BT");
    expect(badgeLetters("eth", "crypto")).toBe("ET");
  });

  it("strips stock exchange suffixes via displaySymbol", () => {
    expect(badgeLetters("RELIANCE.NS", "stock")).toBe("RE");
  });

  it("falls back to ? for empty symbols", () => {
    expect(badgeLetters("", "crypto")).toBe("?");
  });
});
