import type { MoverRow, MoversResponse } from "@stridebot/contract/types";

const CURRENCY_PREFIX: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  NGN: "₦",
  JPY: "¥",
  BRL: "R$",
  BTC: "₿",
};

export function fmtMoney(v: number | null | undefined, currency = "USD"): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sym = CURRENCY_PREFIX[(currency || "USD").toUpperCase()] ?? "$";
  const abs = Math.abs(v);
  const maxFrac = abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  // minimumFractionDigits must never exceed maximum (RangeError at
  // runtime for values ≥1000 with a fixed minimum of 2 — caught by
  // the Phase 5 runtime drive, not by typecheck).
  const minFrac = Math.min(abs >= 1 ? 2 : 0, maxFrac);
  return `${v < 0 ? "-" : ""}${sym}${abs.toLocaleString("en-US", {
    maximumFractionDigits: maxFrac,
    minimumFractionDigits: minFrac,
  })}`;
}

export function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

/**
 * Display name for a leaderboard entry. The backend resolves names and
 * never emits a bare numeric id (users.first_name phase), but the
 * client re-checks the invariant: a numeric-id-as-username from an old
 * payload must render as "Anonymous", never as digits (that was the
 * original bug class on both surfaces).
 */
export function leaderDisplayName(e: { username?: string | null; first_name?: string | null }): string {
  for (const cand of [e.username, e.first_name]) {
    const name = cand?.trim();
    if (name && !/^\d+$/.test(name)) return name;
  }
  return "Anonymous";
}

/**
 * Only http(s) URLs may be handed to Linking.openURL (insights feed
 * items, future chat links). Feed content is third-party data: a
 * `javascript:`/`tel:`/app-scheme URL must never reach the opener.
 */
export function isOpenableHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Schemes a chat inline link may open, mirroring the backend block
 * parser's gate (bot/webhook/chat_blocks.py ``_safe_link_url``):
 * http/https/tg need a host; mailto/tel need a target; whitespace,
 * quotes, angle brackets and control characters reject outright.
 * Anything else (javascript:, data:, app schemes) degrades to label
 * text in the renderer — never a tappable target.
 */
export function isOpenableUrl(raw: string | null | undefined): boolean {
  if (!raw || /[\s<>"'\u0000-\u001f\u007f]/.test(raw)) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const proto = u.protocol.slice(0, -1).toLowerCase();
  if (proto === "http" || proto === "https" || proto === "tg") return u.host.length > 0;
  if (proto === "mailto" || proto === "tel") return u.host.length > 0 || u.pathname.length > 0;
  return false;
}

export function fmtNum(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/** Display form of a symbol (port of web format.displaySymbol): stock
 * tickers drop the exchange suffix ("DANGOTE-LAGOS" style dots). */
export function displaySymbol(symbol: string, assetType?: string | null): string {
  const upper = (symbol || "").trim().toUpperCase();
  if ((assetType || "").toLowerCase() === "stock" && upper.includes(".")) {
    return upper.slice(0, upper.lastIndexOf("."));
  }
  return upper;
}

/** Fear & Greed bands (port of web fear_greed.ts; ceilings mirror the
 * bot's canonical bands 25/45/75 so surfaces never disagree). */
const FG_CEILINGS = [24, 44, 55, 74] as const;
const FG_LABELS = ["Extreme Fear", "Fear", "Neutral", "Greed", "Extreme Greed"] as const;
const FG_COLORS = ["#ef4444", "#f97316", "#eab308", "#84cc16", "#22c55e"] as const;
function fgBand(value: number): number {
  for (let i = 0; i < FG_CEILINGS.length; i++) if (value <= FG_CEILINGS[i]) return i;
  return FG_CEILINGS.length;
}
export function fgLabel(value: number): string {
  return FG_LABELS[fgBand(value)];
}
export function fgColor(value: number): string {
  return FG_COLORS[fgBand(value)];
}

/**
 * Tone for a table cell that is exactly a signed percentage
 * ("+1.8%", "-0.4%", "▲ +1.8%", "▼ −0.4%"): drives gain/loss coloring
 * in chat tables. Anything else (prices, names, unsigned %) is null.
 */
export function percentTone(text: string): "gain" | "loss" | null {
  const m = /^\s*[▲▼]?\s*([+\-−])\s*\d[\d,]*(?:\.\d+)?\s*%\s*$/.exec(text ?? "");
  if (!m) return null;
  return m[1] === "+" ? "gain" : "loss";
}

const STREAM_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  laquo: "«",
  raquo: "»",
};

/**
 * Display form of RAW streaming text (model HTML + markdown mix).
 *
 * Delta events carry the unconverted model stream — `<b>`, `<br>`,
 * links, entities, code fences — which the inline renderer can't show
 * as-is, so mid-stream it looked unformatted and then "converted" when
 * the server-parsed blocks landed at `done`. This converts the subset
 * the inline renderer understands (bold/italic/code/links/headings
 * lines preserved), strips the rest, drops code-fence lines (their
 * content stays readable), and trims dangling partial tags/entities at
 * chunk edges. Tables still land as tables only at `done` — mid-stream
 * they read as pipe text, which is the accepted residual.
 * Pure (unit tested); the finished render always uses server blocks.
 */
let lastStreamRaw = "";
let lastStreamOut = "";

/**
 * Memoized entry point: parent re-renders that don't change the
 * raw stream (typing in the composer, scroll settles) previously
 * re-ran ~15 regex passes over the whole reply each time. The
 * underlying conversion is pure, so identical input returns the
 * identical output.
 */
export function streamingMarkdownText(raw: string): string {
  const input = raw ?? "";
  if (input === lastStreamRaw) return lastStreamOut;
  const out = convertStreamingText(input);
  lastStreamRaw = input;
  lastStreamOut = out;
  return out;
}

function convertStreamingText(raw: string): string {
  let s = raw ?? "";
  // Links first (same scheme gate as finished blocks).
  s = s.replace(/<a\s[^>]*?href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, url: string, label: string) =>
    isOpenableUrl(url.trim()) ? `[${label}](${url.trim()})` : label,
  );
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<hr\b[^>]*>/gi, "\n\n---\n\n");
  s = s.replace(/<blockquote[^>]*>/gi, "\n> ");
  s = s.replace(/<\/?tg-spoiler\b[^>]*>/gi, "||");
  s = s.replace(/<\/?sub\b[^>]*>/gi, "~");
  s = s.replace(/<\/?sup\b[^>]*>/gi, "^");
  s = s.replace(/<\/?mark\b[^>]*>/gi, "==");
  s = s.replace(/<(?:u|ins)\b[^>]*>/gi, "__").replace(/<\/(?:u|ins)\s*>/gi, "__");
  s = s.replace(/<li[^>]*>/gi, "\n• ");
  s = s.replace(/<\/(p|div|tr|h[1-6]|blockquote|pre)\s*>/gi, "\n");
  s = s.replace(/<(b|strong)[^>]*>/gi, "**").replace(/<\/(b|strong)\s*>/gi, "**");
  s = s.replace(/<(i|em)[^>]*>/gi, "*").replace(/<\/(i|em)\s*>/gi, "*");
  s = s.replace(/<code[^>]*>/gi, "`").replace(/<\/code\s*>/gi, "`");
  s = s.replace(/<[^>]*>/g, "");
  // Entities: decode until stable (≤3 passes, double-escaped input safe).
  for (let pass = 0; pass < 3; pass++) {
    const next = s.replace(/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (m, body: string) => {
      if (body.startsWith("#x") || body.startsWith("#X")) {
        const code = parseInt(body.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      if (body.startsWith("#")) {
        const code = parseInt(body.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return STREAM_ENTITIES[body.toLowerCase()] ?? m;
    });
    if (next === s) break;
    s = next;
  }
  // Drop fence marker lines (content remains, backticks would show raw).
  // Pipe-table lines lose their pipes/separator mid-stream (the real
  // aligned table lands at `done`); prose lines containing a "|" are
  // untouched because only line-leading pipes trigger the transform.
  s = s
    .split("\n")
    .filter((line) => !/^\s*```/.test(line))
    .map((line) => {
      const t = line.trim();
      // Pipe-table separators drop mid-stream; a bare `---` is a
      // Rich divider and must survive.
      if (t.includes("|") && t.includes("-") && /^\|?[\s:|-]+\|?$/.test(t)) return null;
      if (t.startsWith("|") && !t.startsWith("||") && t.includes("|", 1)) {
        return t
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim())
          .join("   ");
      }
      return line;
    })
    .filter((line): line is string => line !== null)
    .join("\n")
    .replace(/^\n+/, "");
  // Dangling partial tag/entity at the chunk edge (heals next delta).
  s = s.replace(/<[^>]*$/, "").replace(/&[#a-z0-9]*$/i, "");
  return s;
}

/** Compact relative timestamp (port of web format.timeAgo). */
export function timeAgo(iso: string, now: Date = new Date()): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.floor((now.getTime() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Directional arrow for a prediction range label (port of the web
 * Boards logic): wording first, then shorthand, then prod ordering. */
export function rangeArrow(label: string, index: number, count: number): string {
  const text = label.trim().toLowerCase();
  if (/plummet|\bdown\b/.test(text) || text.startsWith("<")) return "↓";
  if (/surge|\bup\b/.test(text) || text.endsWith("+")) return "↑";
  return index * 2 < count ? "↑" : "↓";
}

// ── Sparkline geometry (pure; Sparkline.tsx renders these points) ────────────

export interface SparkPoint {
  x: number;
  y: number;
}

/** Normalized polyline points for a series, or null when <2 finite values. */
export function sparklinePoints(
  data: number[],
  width = 120,
  height = 40,
): { points: SparkPoint[]; min: number; max: number } | null {
  const finite = data.filter((v) => Number.isFinite(v));
  if (finite.length < 2) return null;
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const range = max - min || 1;
  const pad = 2;
  const points = finite.map((v, i) => ({
    x: pad + (i / (finite.length - 1)) * (width - pad * 2),
    y: pad + (1 - (v - min) / range) * (height - pad * 2),
  }));
  return { points, min, max };
}

/** Y of a dashed target line within the sparkline range, or null when the
 * target is absent/non-finite/outside [min, max]. */
export function sparklineTargetY(min: number, max: number, target: number | undefined, height = 40): number | null {
  if (target == null || !Number.isFinite(target) || target < min || target > max) return null;
  const range = max - min || 1;
  const pad = 2;
  return pad + (1 - (target - min) / range) * (height - pad * 2);
}

/** Clamp a progress percentage into [0, 100]; missing/non-finite → 0. */
export function clampPct(v: number | null | undefined): number {
  if (v == null || !Number.isFinite(v)) return 0;
  return Math.min(100, Math.max(0, v));
}

/** Holdings ordering for the Wallet sort switch (web parity): by value
 * desc (nulls as 0), or by |24h change| desc. Stable for ties. */
export function sortHoldings<T extends { value?: number | null; change_24h?: number | null }>(
  holdings: T[],
  sortBy: "value" | "change",
): T[] {
  return [...holdings].sort((a, b) =>
    sortBy === "value" ? (b.value ?? 0) - (a.value ?? 0) : Math.abs(b.change_24h ?? 0) - Math.abs(a.change_24h ?? 0),
  );
}

/** The four movers pages in deck order (web MoversCard parity). */
/**
 * Find a symbol's movers row (crypto pages first, then stocks) — the
 * Market card's fallback source for price/icon/change when the market
 * endpoint nulls them (movers serve from cached DB rows more often).
 */
export function findMoverRow(
  movers: MoversResponse | null | undefined,
  symbol: string,
): MoverRow | null {
  if (!movers) return null;
  const wanted = displaySymbol(symbol, "crypto");
  const pages = [
    movers.crypto_mcap ?? [],
    movers.crypto_gainers ?? [],
    movers.stocks_mcap ?? [],
    movers.stocks_movers ?? [],
  ];
  for (const rows of pages) {
    const hit = rows.find((r) => displaySymbol(r.symbol, "crypto") === wanted);
    if (hit) return hit;
  }
  return null;
}

export function moversPages(movers: MoversResponse | null | undefined): {
  id: string;
  label: string;
  short: string;
  rows: MoverRow[];
  type: "crypto" | "stock";
}[] {
  if (!movers) return [];
  return [
    { id: "crypto-mcap", label: "Crypto · Market cap", short: "Crypto", rows: movers.crypto_mcap ?? [], type: "crypto" },
    { id: "crypto-gainers", label: "Crypto · 24h gainers", short: "Gainers", rows: movers.crypto_gainers ?? [], type: "crypto" },
    { id: "stocks-mcap", label: "Stocks · Market cap", short: "Stocks", rows: movers.stocks_mcap ?? [], type: "stock" },
    { id: "stocks-movers", label: "Stocks · 24h movers", short: "Movers", rows: movers.stocks_movers ?? [], type: "stock" },
  ];
}
