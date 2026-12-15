import { describe, expect, it } from "vitest";
import {
  blockquoteContent,
  bulletLine,
  headingLevel,
  isDividerLine,
  isEvidenceMarkerLine,
  isTableSeparatorLine,
  lastContentLineIndex,
  parseInline,
  parseInlineCached,
  pipeRowCells,
  streamingWordTokens,
  TABLE_COLUMN_GAP,
  TABLE_ROW_PADDING_X,
  tableColumnWidths,
  tailFadeOpacity,
} from "./inlineMarkdown";

describe("parseInline", () => {
  it("plain text passes through as one span", () => {
    expect(parseInline("hello world")).toEqual([{ text: "hello world" }]);
    expect(parseInline("")).toEqual([]);
  });

  it("bold / italic / strike / code spans", () => {
    expect(parseInline("BTC is **$97,120** today")).toEqual([
      { text: "BTC is " },
      { text: "$97,120", bold: true },
      { text: " today" },
    ]);
    expect(parseInline("a *little* dip")).toEqual([{ text: "a " }, { text: "little", italic: true }, { text: " dip" }]);
    expect(parseInline("~~old~~ new")).toEqual([{ text: "old", strike: true }, { text: " new" }]);
    expect(parseInline("run `npm test` now")).toEqual([
      { text: "run " },
      { text: "npm test", code: true },
      { text: " now" },
    ]);
  });

  it("nested italic inside bold inherits both flags", () => {
    expect(parseInline("**bold *and italic* end**")).toEqual([
      { text: "bold ", bold: true },
      { text: "and italic", bold: true, italic: true },
      { text: " end", bold: true },
    ]);
  });

  it("safe links attach the URL (incl. tg: and bold labels)", () => {
    expect(parseInline("see [CoinGecko](https://www.coingecko.com/en/coins/bitcoin)")).toEqual([
      { text: "see " },
      { text: "CoinGecko", link: "https://www.coingecko.com/en/coins/bitcoin" },
    ]);
    expect(parseInline("[**docs**](https://example.com)")).toEqual([
      { text: "docs", bold: true, link: "https://example.com" },
    ]);
    expect(parseInline("[bot](tg://resolve?domain=AskStrideBot)")).toEqual([
      { text: "bot", link: "tg://resolve?domain=AskStrideBot" },
    ]);
  });

  it("unsafe link schemes degrade to plain label text", () => {
    expect(parseInline("[click](javascript:alert(1))")).toEqual([{ text: "click" }]);
    expect(parseInline("[x](data:text/html;base64,PHNjcmlwdD4=)")).toEqual([{ text: "x" }]);
    expect(parseInline("[x](https://exa mple.com)")).toEqual([{ text: "x" }]);
  });

  it("unmatched markers stay literal", () => {
    expect(parseInline("2 ** 3 = 6")).toEqual([{ text: "2 ** 3 = 6" }]);
    expect(parseInline("a * b")).toEqual([{ text: "a * b" }]);
    expect(parseInline("no closing `tick")).toEqual([{ text: "no closing `tick" }]);
  });

  it("multiplication asterisks are not italic", () => {
    expect(parseInline("cost = 2 * 3 * 4 units")).toEqual([{ text: "cost = 2 * 3 * 4 units" }]);
  });

  it("code spans are literal (no nested parsing)", () => {
    expect(parseInline("`**not bold**`")).toEqual([{ text: "**not bold**", code: true }]);
  });

  it("stress: asterisk/link floods terminate promptly", () => {
    const flood = ("**a".repeat(5000) + " ").repeat(2) + "[".repeat(5000) + "](" + "x".repeat(20000);
    const started = Date.now();
    const spans = parseInline(flood);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.map((s) => s.text).join("").length).toBeGreaterThan(0);
  });
});

describe("headingLevel", () => {
  it("counts leading hashes 1–6 with required whitespace", () => {
    expect(headingLevel("# Title")).toBe(1);
    expect(headingLevel("## Sub")).toBe(2);
    expect(headingLevel("###### Deep")).toBe(6);
    expect(headingLevel("#  double space")).toBe(1);
  });

  it("non-headings are level 0", () => {
    expect(headingLevel("####### seven hashes")).toBe(0);
    expect(headingLevel("#nospace")).toBe(0);
    expect(headingLevel("text # not a heading")).toBe(0);
    expect(headingLevel("")).toBe(0);
    expect(headingLevel("- list item")).toBe(0);
  });
});

describe("parseInlineCached", () => {
  it("returns parseInline results and caches by content", () => {
    const a = parseInlineCached("hi **there**");
    expect(a).toEqual(parseInline("hi **there**"));
    // Same array identity on the second call (cache hit).
    expect(parseInlineCached("hi **there**")).toBe(a);
    expect(parseInlineCached("")).toEqual([]);
  });
});

describe("bulletLine", () => {
  it("normalizes -, * and • markers to a real bullet", () => {
    expect(bulletLine("* The IPO is open")).toEqual({ marker: "•", content: "The IPO is open", indent: 0 });
    expect(bulletLine("- $48,121 USD")).toEqual({ marker: "•", content: "$48,121 USD", indent: 0 });
    expect(bulletLine("• already a bullet")).toEqual({ marker: "•", content: "already a bullet", indent: 0 });
    expect(bulletLine("  - indented item")).toEqual({ marker: "•", content: "indented item", indent: 1 });
    expect(bulletLine("    - deeper item")).toEqual({ marker: "•", content: "deeper item", indent: 2 });
  });

  it("keeps numbered markers literal", () => {
    expect(bulletLine("1. First step")).toEqual({ marker: "1.", content: "First step", indent: 0 });
    expect(bulletLine("12) Twelfth")).toEqual({ marker: "12)", content: "Twelfth", indent: 0 });
  });

  it("detects task-list items", () => {
    expect(bulletLine("- [ ] buy BTC")).toEqual({
      marker: "•",
      content: "buy BTC",
      indent: 0,
      task: true,
      checked: false,
    });
    expect(bulletLine("- [x] sold ETH")).toEqual({
      marker: "•",
      content: "sold ETH",
      indent: 0,
      task: true,
      checked: true,
    });
    expect(bulletLine("- [X] done too")).toMatchObject({ task: true, checked: true });
  });

  it("does not mistake italics or negatives for bullets", () => {
    expect(bulletLine("*emphasis* leads this line")).toBeNull();
    expect(bulletLine("-5% today")).toBeNull();
    expect(bulletLine("plain prose")).toBeNull();
    expect(bulletLine("---")).toBeNull();
  });
});

describe("rich inline spans", () => {
  it("parses spoiler / underline / mark / sub / sup", () => {
    expect(parseInline("a ||secret|| b")).toEqual([
      { text: "a " },
      { text: "secret", spoiler: true },
      { text: " b" },
    ]);
    expect(parseInline("__under__ and ==marked==")).toEqual([
      { text: "under", underline: true },
      { text: " and " },
      { text: "marked", mark: true },
    ]);
    expect(parseInline("H~2~O and x^2^")).toEqual([
      { text: "H" },
      { text: "2", sub: true },
      { text: "O and x" },
      { text: "2", sup: true },
    ]);
  });

  it("nested formatting inside a spoiler flattens to one span", () => {
    expect(parseInline("||a **b** c||")).toEqual([{ text: "a b c", spoiler: true }]);
  });

  it("strikethrough still wins over single-tilde subscript", () => {
    expect(parseInline("~~gone~~")).toEqual([{ text: "gone", strike: true }]);
  });
});

describe("divider and blockquote lines", () => {
  it("detects horizontal rules", () => {
    expect(isDividerLine("---")).toBe(true);
    expect(isDividerLine(" *** ")).toBe(true);
    expect(isDividerLine("___")).toBe(true);
    expect(isDividerLine("--")).toBe(false);
    expect(isDividerLine("- item")).toBe(false);
  });

  it("extracts blockquote content", () => {
    expect(blockquoteContent("> quoted text")).toBe("quoted text");
    expect(blockquoteContent(">> nested")).toBe("> nested");
    expect(blockquoteContent("plain > not a quote")).toBeNull();
  });
});

describe("lastContentLineIndex", () => {
  it("skips trailing empty lines (streamed chunks end with newline)", () => {
    expect(lastContentLineIndex(["a", "b"])).toBe(1);
    expect(lastContentLineIndex(["a", "b", ""])).toBe(1);
    expect(lastContentLineIndex(["a", "", ""])).toBe(0);
    expect(lastContentLineIndex(["only"])).toBe(0);
    expect(lastContentLineIndex([])).toBe(0);
  });
});

describe("streamingWordTokens", () => {
  it("splits words and whitespace, preserving span styles", () => {
    const spans = parseInline("hi **there** you");
    const toks = streamingWordTokens(spans);
    expect(toks.map((t) => t.text)).toEqual(["hi", " ", "there", " ", "you"]);
    expect(toks.map((t) => t.words)).toEqual([1, 0, 1, 0, 1]);
    expect(toks[2].span.bold).toBe(true);
  });

  it("keeps a spoiler span as one token with its word count", () => {
    const toks = streamingWordTokens(parseInline("x ||a b c|| y"));
    const spoiler = toks.find((t) => t.span.spoiler);
    expect(spoiler).toMatchObject({ text: "a b c", words: 3 });
  });
});

describe("tailFadeOpacity", () => {
  it("newest word faintest, solid after 8 words back", () => {
    expect(tailFadeOpacity(0)).toBeCloseTo(0.4);
    expect(tailFadeOpacity(3)).toBeCloseTo(0.655);
    expect(tailFadeOpacity(7)).toBeCloseTo(0.995);
    expect(tailFadeOpacity(8)).toBe(1);
    expect(tailFadeOpacity(50)).toBe(1);
  });
});

describe("isEvidenceMarkerLine", () => {
  it("matches bare citation marker lines only", () => {
    expect(isEvidenceMarkerLine("【EVIDENCE】")).toBe(true);
    expect(isEvidenceMarkerLine("  [EVIDENCE · browser] ")).toBe(true);
    expect(isEvidenceMarkerLine("Source: [EVIDENCE] tavily")).toBe(false);
    expect(isEvidenceMarkerLine("The evidence is clear")).toBe(false);
  });
});

describe("pipe rows", () => {
  it("splits cells and drops outer pipes", () => {
    expect(pipeRowCells("Item | Status | Notes")).toEqual(["Item", "Status", "Notes"]);
    expect(pipeRowCells("| Macro drivers | Correlation | Bloomberg |")).toEqual([
      "Macro drivers",
      "Correlation",
      "Bloomberg",
    ]);
  });

  it("rejects non-rows and single cells", () => {
    expect(pipeRowCells("no pipes here")).toBeNull();
    expect(pipeRowCells("| only one |")).toBeNull();
    expect(pipeRowCells("a | b | c".replace(/\|/g, "¦"))).toBeNull();
  });

  it("detects separator rows", () => {
    expect(isTableSeparatorLine("| --- | :---: | ---: |")).toBe(true);
    expect(isTableSeparatorLine("Item | Status")).toBe(false);
    expect(isTableSeparatorLine("---")).toBe(false);
  });
});

describe("tableColumnWidths", () => {
  const totalOf = (widths: number[]) =>
    widths.reduce((a, b) => a + b, 0) +
    TABLE_ROW_PADDING_X * 2 +
    TABLE_COLUMN_GAP * Math.max(0, widths.length - 1);

  it("returns no widths for empty input", () => {
    expect(tableColumnWidths([], 330)).toEqual([]);
    expect(tableColumnWidths([[], []], 330)).toEqual([]);
  });

  it("scales a small table up to fill the available width", () => {
    const widths = tableColumnWidths(
      [
        ["Coin", "Price"],
        ["BTC", "$97,120"],
        ["ETH", "$3,450"],
      ],
      330,
    );
    expect(widths).toHaveLength(2);
    expect(totalOf(widths)).toBeCloseTo(330, 0);
  });

  it("keeps natural widths (scrollable) for a wide metrics table", () => {
    // Device-report shape: 4 columns, prose in Interpretation.
    const widths = tableColumnWidths(
      [
        ["Metric", "Calculation", "Result (USD)", "Interpretation"],
        ["Current market value", "0.01 BTC \u00d7 $48,608 + 10 SOL \u00d7 $58.23", "$1,068.38", "Baseline for all downstream ratios."],
        ["Overall P&L", "Market \u2212 Cost", "-$265.55 (-19.9%)", "Current loss; a 30-day loss of ~2.4 % (see attribution)."],
        [
          "Daily volatility (\u03c3)",
          "\u03c1 \u2248 0.73 (30-day correlation)",
          "4.8 % / day (≈ 75 % annualised)",
          "The portfolio is more volatile than a pure-BTC position because SOL's beta is higher.",
        ],
      ],
      330,
    );
    expect(widths).toHaveLength(4);
    // Natural total overflows the bubble: the table scrolls sideways.
    expect(totalOf(widths)).toBeGreaterThan(330);
    // Prose/Calculation columns get the room; nothing is starved.
    expect(widths[3]).toBeGreaterThanOrEqual(widths[1]);
    expect(widths[1]).toBeGreaterThan(widths[2]);
    expect(widths[2]).toBeGreaterThan(widths[0] * 0.8);
    // Cap: no column wider than ~34 chars of prose.
    expect(Math.max(...widths)).toBeLessThanOrEqual(34 * 6.4 + 16 + 1);
  });

  it("floors at the longest word so tokens never break mid-word", () => {
    const widths = tableColumnWidths(
      [
        ["When", "Note"],
        ["December 16 2026", "ok"],
      ],
      120,
    );
    // "December" is 8 chars: column must fit it plus padding.
    expect(widths[0]).toBeGreaterThanOrEqual(8 * 6.4 + 16);
  });

  it("keeps over-cap long tokens unbroken (word floor beats prose cap)", () => {
    const token = "a".repeat(40);
    const widths = tableColumnWidths(
      [
        ["Hash", "Note"],
        [token, "ok"],
      ],
      330,
    );
    expect(widths[0]).toBeGreaterThanOrEqual(40 * 6.4 + 16);
  });

  it("measures visible text, ignoring markdown markers", () => {
    const plain = tableColumnWidths([["**$97,120**"]], 1000);
    const marked = tableColumnWidths([["$97,120"]], 1000);
    expect(plain).toEqual(marked);
  });

  it("tolerates ragged rows with missing cells", () => {
    const widths = tableColumnWidths([["a", "bb"], ["ccc"]], 330);
    expect(widths).toHaveLength(2);
    expect(widths.every((w) => w > 0)).toBe(true);
  });
});
