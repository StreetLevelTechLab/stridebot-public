import { describe, expect, it } from "vitest";
import { clampPct, displaySymbol, fgColor, fgLabel, findMoverRow, fmtMoney, fmtNum, fmtPct, isOpenableHttpUrl, isOpenableUrl, leaderDisplayName, moversPages, percentTone, rangeArrow, sortHoldings, sparklinePoints, sparklineTargetY, streamingMarkdownText, timeAgo } from "./format";

describe("fmtMoney", () => {
  it("formats across magnitude ranges without RangeError", () => {
    expect(fmtMoney(0)).toBe("$0");
    expect(fmtMoney(0.5)).toBe("$0.5");
    expect(fmtMoney(0.0042)).toBe("$0.0042");
    expect(fmtMoney(12.5)).toBe("$12.50");
    expect(fmtMoney(999.99)).toBe("$999.99");
    expect(fmtMoney(1000)).toBe("$1,000");
    expect(fmtMoney(97120.4)).toBe("$97,120");
    expect(fmtMoney(1_500_000_000)).toBe("$1,500,000,000");
  });

  it("handles sign, currency, and missing values", () => {
    expect(fmtMoney(-2500)).toBe("-$2,500");
    expect(fmtMoney(5000, "NGN")).toBe("₦5,000");
    expect(fmtMoney(null)).toBe("—");
    expect(fmtMoney(undefined)).toBe("—");
    expect(fmtMoney(Number.NaN)).toBe("—");
  });

  it("prefixes every display currency (Settings currency parity)", () => {
    expect(fmtMoney(12, "EUR")).toBe("€12.00");
    expect(fmtMoney(12, "GBP")).toBe("£12.00");
    expect(fmtMoney(1200, "JPY")).toBe("¥1,200");
    expect(fmtMoney(12, "BRL")).toBe("R$12.00");
    expect(fmtMoney(0.5, "BTC")).toBe("₿0.5");
    expect(fmtMoney(12, "ngn")).toBe("₦12.00"); // case-insensitive
    expect(fmtMoney(12, "XXX")).toBe("$12.00"); // unknown falls back to $
  });
});

describe("leaderDisplayName", () => {
  it("prefers username, then first_name, trims whitespace", () => {
    expect(leaderDisplayName({ username: "satoshi", first_name: "Sat" })).toBe("satoshi");
    expect(leaderDisplayName({ first_name: "Ada" })).toBe("Ada");
    expect(leaderDisplayName({ username: "  ada  " })).toBe("ada");
  });

  it("never renders an all-digits id as a name", () => {
    expect(leaderDisplayName({ username: "123456789", first_name: "Ada" })).toBe("Ada");
    expect(leaderDisplayName({ username: "123456789" })).toBe("Anonymous");
    expect(leaderDisplayName({ username: "", first_name: "  " })).toBe("Anonymous");
    expect(leaderDisplayName({})).toBe("Anonymous");
    expect(leaderDisplayName({ username: null, first_name: null })).toBe("Anonymous");
  });
});

describe("isOpenableHttpUrl", () => {
  it("allows http/https only — feed-controlled schemes never reach the opener", () => {
    expect(isOpenableHttpUrl("https://example.com/a?b=1")).toBe(true);
    expect(isOpenableHttpUrl("http://example.com")).toBe(true);
    expect(isOpenableHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isOpenableHttpUrl("tg://resolve?domain=x")).toBe(false);
    expect(isOpenableHttpUrl("tel:+123")).toBe(false);
    expect(isOpenableHttpUrl("//example.com/no-scheme")).toBe(false);
    expect(isOpenableHttpUrl("not a url")).toBe(false);
    expect(isOpenableHttpUrl("")).toBe(false);
    expect(isOpenableHttpUrl(null)).toBe(false);
    expect(isOpenableHttpUrl(undefined)).toBe(false);
  });
});

describe("isOpenableUrl (chat inline links, backend scheme allowlist)", () => {
  it("allows http/https/tg with host, mailto/tel with target", () => {
    expect(isOpenableUrl("https://example.com/x?y=1")).toBe(true);
    expect(isOpenableUrl("http://example.com")).toBe(true);
    expect(isOpenableUrl("tg://resolve?domain=AskStrideBot")).toBe(true);
    expect(isOpenableUrl("mailto:a@b.com")).toBe(true);
    expect(isOpenableUrl("tel:+2348000000000")).toBe(true);
  });

  it("rejects dangerous schemes, host-less URLs, and smuggled whitespace/quotes", () => {
    expect(isOpenableUrl("javascript:alert(1)")).toBe(false);
    expect(isOpenableUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isOpenableUrl("https://")).toBe(false);
    expect(isOpenableUrl("mailto:")).toBe(false);
    expect(isOpenableUrl("https://exa mple.com")).toBe(false);
    expect(isOpenableUrl('https://example.com/"x"')).toBe(false);
    expect(isOpenableUrl("//example.com/no-scheme")).toBe(false);
    expect(isOpenableUrl("")).toBe(false);
    expect(isOpenableUrl(null)).toBe(false);
  });
});

describe("displaySymbol / fg bands / timeAgo / rangeArrow (web ports)", () => {
  it("strips stock exchange suffixes, uppercases the rest", () => {
    expect(displaySymbol("DANGCEM.LG", "stock")).toBe("DANGCEM");
    expect(displaySymbol("btc")).toBe("BTC");
    expect(displaySymbol("AAPL", "stock")).toBe("AAPL");
    expect(displaySymbol("  eth  ")).toBe("ETH");
  });

  it("fg bands match the canonical 25/45/75 boundaries", () => {
    expect(fgLabel(0)).toBe("Extreme Fear");
    expect(fgLabel(24)).toBe("Extreme Fear");
    expect(fgLabel(25)).toBe("Fear");
    expect(fgLabel(45)).toBe("Neutral");
    expect(fgLabel(56)).toBe("Greed");
    expect(fgLabel(75)).toBe("Extreme Greed");
    expect(fgColor(10)).toBe("#ef4444");
    expect(fgColor(90)).toBe("#22c55e");
  });

  it("timeAgo compacts minutes/hours/days", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(timeAgo("2026-12-11T11:59:30Z", now)).toBe("just now");
    expect(timeAgo("2026-12-11T11:30:00Z", now)).toBe("30m ago");
    expect(timeAgo("2026-12-11T09:00:00Z", now)).toBe("3h ago");
    expect(timeAgo("2026-12-09T12:00:00Z", now)).toBe("2d ago");
    expect(timeAgo("not-a-date", now)).toBe("");
    expect(timeAgo("", now)).toBe("");
  });

  it("rangeArrow wording-first, ordering fallback", () => {
    const labels = ["Surge above $98,500", "Up $97,000 – $98,500", "Down $95,500 – $97,000", "Plummet below $95,500"];
    expect(labels.map((l, i) => rangeArrow(l, i, labels.length))).toEqual(["↑", "↑", "↓", "↓"]);
    expect(rangeArrow("<63,000", 0, 4)).toBe("↓");
    expect(rangeArrow("65,000+", 3, 4)).toBe("↑");
    expect(rangeArrow("bucket", 0, 4)).toBe("↑");
    expect(rangeArrow("bucket", 3, 4)).toBe("↓");
  });
});

describe("sparkline geometry", () => {
  it("maps min/max to the padded box corners", () => {
    const g = sparklinePoints([10, 20, 15]);
    expect(g).not.toBeNull();
    expect(g!.min).toBe(10);
    expect(g!.max).toBe(20);
    expect(g!.points[0]).toEqual({ x: 2, y: 38 });
    expect(g!.points[1]).toEqual({ x: 60, y: 2 });
    expect(g!.points[2].y).toBeGreaterThan(2);
    expect(g!.points[2].y).toBeLessThan(38);
  });

  it("flat series uses range=1 instead of dividing by zero", () => {
    const g = sparklinePoints([5, 5, 5]);
    expect(g!.points.every((p) => p.y === 38)).toBe(true);
  });

  it("filters non-finite values and rejects <2 finite points", () => {
    expect(sparklinePoints([])).toBeNull();
    expect(sparklinePoints([1])).toBeNull();
    expect(sparklinePoints([Number.NaN, Number.POSITIVE_INFINITY])).toBeNull();
    const g = sparklinePoints([1, Number.NaN, 3]);
    expect(g!.points).toHaveLength(2);
  });

  it("target line only inside the range", () => {
    expect(sparklineTargetY(10, 20, 15)).toBeCloseTo(20);
    expect(sparklineTargetY(10, 20, 10)).toBe(38);
    expect(sparklineTargetY(10, 20, 20)).toBe(2);
    expect(sparklineTargetY(10, 20, 9)).toBeNull();
    expect(sparklineTargetY(10, 20, 21)).toBeNull();
    expect(sparklineTargetY(10, 20, undefined)).toBeNull();
    expect(sparklineTargetY(10, 20, Number.NaN)).toBeNull();
  });
});

describe("clampPct / sortHoldings / moversPages", () => {
  it("clampPct bounds and defaults", () => {
    expect(clampPct(45)).toBe(45);
    expect(clampPct(150)).toBe(100);
    expect(clampPct(-3)).toBe(0);
    expect(clampPct(null)).toBe(0);
    expect(clampPct(undefined)).toBe(0);
    expect(clampPct(Number.NaN)).toBe(0);
  });

  it("sortHoldings by value desc with nulls as zero, input untouched", () => {
    const input = [
      { symbol: "B", value: 10, change_24h: 1 },
      { symbol: "A", value: 30, change_24h: -9 },
      { symbol: "C", value: null, change_24h: 5 },
    ];
    expect(sortHoldings(input, "value").map((h) => h.symbol)).toEqual(["A", "B", "C"]);
    expect(input.map((h) => h.symbol)).toEqual(["B", "A", "C"]); // not mutated
  });

  it("sortHoldings by absolute change desc", () => {
    const input = [
      { symbol: "B", value: 10, change_24h: 1 },
      { symbol: "A", value: 30, change_24h: -9 },
      { symbol: "C", value: 5, change_24h: 5 },
    ];
    expect(sortHoldings(input, "change").map((h) => h.symbol)).toEqual(["A", "C", "B"]);
    expect(sortHoldings([], "value")).toEqual([]);
  });

  it("moversPages keeps deck order, distinct short labels, empty-safe", () => {
    const row = { symbol: "BTC" };
    const pages = moversPages({
      ok: true,
      crypto_mcap: [row],
      crypto_gainers: [],
    } as never);
    expect(pages.map((p) => p.id)).toEqual(["crypto-mcap", "crypto-gainers", "stocks-mcap", "stocks-movers"]);
    expect(new Set(pages.map((p) => p.short)).size).toBe(4);
    expect(pages[0].rows).toEqual([row]);
    expect(pages[2].rows).toEqual([]);
    expect(moversPages(null)).toEqual([]);
    expect(moversPages(undefined)).toEqual([]);
  });

  it("findMoverRow searches crypto pages first, case-insensitively", () => {
    const movers = {
      ok: true,
      crypto_mcap: [{ symbol: "BTC", price: 47732, icon: "https://img/btc.png" }],
      crypto_gainers: [{ symbol: "ETH", price: 1464 }],
      stocks_mcap: [],
      stocks_movers: [],
    } as never;
    expect(findMoverRow(movers, "eth")?.price).toBe(1464);
    expect(findMoverRow(movers, "BTC")?.icon).toBe("https://img/btc.png");
    expect(findMoverRow(movers, "DOGE")).toBeNull();
    expect(findMoverRow(null, "BTC")).toBeNull();
    expect(findMoverRow(undefined, "BTC")).toBeNull();
  });
});

describe("streamingMarkdownText", () => {
  it("converts inline HTML to the renderer's markdown forms", () => {
    expect(streamingMarkdownText("<b>BTC</b> at <i>$97k</i>")).toBe("**BTC** at *$97k*");
    expect(streamingMarkdownText("<strong>a</strong> <em>b</em> <code>x=1</code>")).toBe("**a** *b* `x=1`");
    expect(streamingMarkdownText("one<br>two<br/>three")).toBe("one\ntwo\nthree");
    expect(streamingMarkdownText("<p>para</p><p>next</p>")).toBe("para\nnext\n");
    expect(streamingMarkdownText("<ul><li>one</li><li>two</li></ul>")).toBe("• one\n• two");
  });

  it("converts rich block/inline tags to Rich Markdown lines", () => {
    expect(streamingMarkdownText("a<hr>b")).toBe("a\n\n---\n\nb");
    expect(streamingMarkdownText("<blockquote>quoted</blockquote>")).toBe("> quoted\n");
    expect(streamingMarkdownText("<tg-spoiler>x</tg-spoiler><sub>2</sub>H<sup>2</sup>")).toBe(
      "||x||~2~H^2^",
    );
    expect(streamingMarkdownText("<mark>m</mark> <u>u</u>")).toBe("==m== __u__");
  });

  it("gates links by the same scheme allowlist as finished blocks", () => {
    expect(streamingMarkdownText('<a href="https://x.test/a">site</a>')).toBe("[site](https://x.test/a)");
    expect(streamingMarkdownText('<a href="javascript:alert(1)">click</a>')).toBe("click");
    expect(streamingMarkdownText('<a href="tg://user?id=1">dm</a>')).toBe("[dm](tg://user?id=1)");
  });

  it("strips unknown tags, decodes entities (incl. double-escaped), drops fences", () => {
    expect(streamingMarkdownText('<span class="x">hi</span> <u>there</u>')).toBe("hi __there__");
    expect(streamingMarkdownText("Tom &amp; Jerry &amp;rsquo;s &#39;cat&#39; &#x2014; ok")).toBe(
      "Tom & Jerry ’s 'cat' — ok",
    );
    expect(streamingMarkdownText("```ts\nconst x = 1;\n```")).toBe("const x = 1;");
    expect(streamingMarkdownText("a &unknown; b")).toBe("a &unknown; b");
  });

  it("cleans pipe-table lines mid-stream but leaves prose pipes alone", () => {
    expect(streamingMarkdownText("| Symbol | Price |\n| --- | --- |\n| BTC | $1 |")).toBe(
      "Symbol   Price\nBTC   $1",
    );
    expect(streamingMarkdownText("choose a | b")).toBe("choose a | b");
  });

  it("trims dangling partial tag/entity at the chunk edge only", () => {
    expect(streamingMarkdownText("hello <b")).toBe("hello ");
    expect(streamingMarkdownText("fish &am")).toBe("fish ");
    expect(streamingMarkdownText("full sentence.")).toBe("full sentence.");
    expect(streamingMarkdownText("")).toBe("");
  });
});

describe("percentTone", () => {
  it("tones signed percentages (ascii, unicode minus, arrows)", () => {
    expect(percentTone("+1.8%")).toBe("gain");
    expect(percentTone("-0.4%")).toBe("loss");
    expect(percentTone("−2.50%")).toBe("loss");
    expect(percentTone("▲ +1.8%")).toBe("gain");
    expect(percentTone("▼ −0.4%")).toBe("loss");
    expect(percentTone("  +12,345.6% ")).toBe("gain");
  });

  it("leaves everything else untoned", () => {
    expect(percentTone("$97,120")).toBeNull();
    expect(percentTone("0.4%")).toBeNull();
    expect(percentTone("BTC")).toBeNull();
    expect(percentTone("+1.8")).toBeNull();
    expect(percentTone("up 1.8%")).toBeNull();
    expect(percentTone("")).toBeNull();
  });
});

describe("fmtPct / fmtNum", () => {
  it("signs percentages and dashes missing values", () => {
    expect(fmtPct(1.8)).toBe("+1.80%");
    expect(fmtPct(-0.4)).toBe("-0.40%");
    expect(fmtPct(null)).toBe("—");
    expect(fmtNum(1234.56789)).toBe("1,234.5679");
    expect(fmtNum(undefined)).toBe("—");
  });
});
