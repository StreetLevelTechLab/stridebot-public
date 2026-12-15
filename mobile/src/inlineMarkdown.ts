// Inline markdown span parser for assistant text blocks.
//
// The backend converts model HTML to markdown-ish text (**bold**,
// *italic*, `code`, [label](url), ~~strike~~) — see
// bot/webhook/chat_blocks.py. The Expo renderer turns that into nested
// RN <Text> spans instead of showing raw asterisks. Pure logic (unit
// tested); rendering lives in InlineText.tsx.
//
// Safety mirrors the backend gate: a link whose URL isOpenableUrl()
// rejects degrades to its label text with no link attached — model
// (or feed) text can never smuggle a javascript:/data: target into a
// tappable span. Unmatched markers stay literal.

import { isOpenableUrl } from "./format";

export interface InlineSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  link?: string;
  /** ||spoiler|| — rendered masked until tapped. */
  spoiler?: boolean;
  /** __underline__ (Rich Markdown set; GFM has no native syntax). */
  underline?: boolean;
  /** ==marked== highlight. */
  mark?: boolean;
  /** ~subscript~ (single tilde; ~~…~~ stays strikethrough). */
  sub?: boolean;
  /** ^superscript^ */
  sup?: boolean;
}

type Style = Pick<
  InlineSpan,
  "bold" | "italic" | "code" | "strike" | "link" | "spoiler" | "underline" | "mark" | "sub" | "sup"
>;

// Bold content may contain single asterisks (nested italic) but not
// "**"; link URLs may contain one level of balanced parens
// (e.g. javascript:alert(1) must tokenize whole so it degrades whole).
// Content lengths are BOUNDED (backend chat_blocks lesson): an
// asterisk flood must not rescan quadratically — past the cap the
// markers simply stay literal.
const TOKEN_SOURCE =
  "(\\*\\*(?:[^*]|\\*(?!\\*)){1,800}\\*\\*|\\|\\|[^|\\n]{1,800}\\|\\||__[^_\\n]{1,800}__|==[^=\\n]{1,800}==|\\*[^\\s*][^*\\n]{0,799}\\*|~~[^~\\n]{1,800}~~|~[^~\\n\\s][^~\\n]{0,79}~|\\^[^\\^\\n\\s][^^\\n]{0,79}\\^|`[^`\\n]{1,800}`|\\[[^\\]]{0,500}\\]\\((?:[^()]|\\([^()]*\\)){0,800}\\))";

function parseInto(text: string, inherited: Style, out: InlineSpan[]): void {
  // Fresh regex per invocation: recursion into nested spans must not
  // disturb the outer scan's lastIndex (a shared /g regex loops here).
  const re = new RegExp(TOKEN_SOURCE, "g");
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), ...inherited });
    const tok = m[0];
    if (tok.startsWith("**")) {
      parseInto(tok.slice(2, -2), { ...inherited, bold: true }, out);
    } else if (tok.startsWith("||")) {
      // Flatten to ONE spoiler span: nested spans would each carry
      // their own tap-to-reveal state and reveal word-by-word.
      // Inner formatting is dropped on reveal (acceptable for a
      // masked span); outer inherited styles still apply.
      const inner: InlineSpan[] = [];
      parseInto(tok.slice(2, -2), {}, inner);
      out.push({ text: inner.map((s) => s.text).join(""), ...inherited, spoiler: true });
    } else if (tok.startsWith("__")) {
      parseInto(tok.slice(2, -2), { ...inherited, underline: true }, out);
    } else if (tok.startsWith("==")) {
      parseInto(tok.slice(2, -2), { ...inherited, mark: true }, out);
    } else if (tok.startsWith("~~")) {
      parseInto(tok.slice(2, -2), { ...inherited, strike: true }, out);
    } else if (tok.startsWith("*")) {
      parseInto(tok.slice(1, -1), { ...inherited, italic: true }, out);
    } else if (tok.startsWith("~")) {
      parseInto(tok.slice(1, -1), { ...inherited, sub: true }, out);
    } else if (tok.startsWith("^")) {
      parseInto(tok.slice(1, -1), { ...inherited, sup: true }, out);
    } else if (tok.startsWith("`")) {
      out.push({ text: tok.slice(1, -1), ...inherited, code: true });
    } else {
      // [label](url)
      const close = tok.indexOf("]");
      const label = tok.slice(1, close);
      const url = tok.slice(close + 2, -1).trim();
      const style: Style = isOpenableUrl(url) ? { ...inherited, link: url } : { ...inherited };
      parseInto(label, style, out);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push({ text: text.slice(last), ...inherited });
}

export function parseInline(text: string): InlineSpan[] {
  if (!text) return [];
  const out: InlineSpan[] = [];
  parseInto(text, {}, out);
  return out.filter((s) => s.text.length > 0);
}

/**
 * Bounded line-level parse cache. During streaming every flush
 * re-rendered ALL lines, but completed lines never change (text
 * only appends) — caching by line content makes per-flush parse
 * cost O(last line) instead of O(reply). Spans are treated as
 * immutable by the renderer. Clear-all eviction at the cap keeps
 * memory bounded without LRU bookkeeping.
 */
const parseCache = new Map<string, InlineSpan[]>();
const PARSE_CACHE_LIMIT = 600;

export function parseInlineCached(text: string): InlineSpan[] {
  if (!text) return [];
  const hit = parseCache.get(text);
  if (hit) return hit;
  const out = parseInline(text);
  if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.clear();
  parseCache.set(text, out);
  return out;
}

/** ATX heading level (1–6) for a line, or 0 when not a heading.
 * Requires whitespace after the hashes (web/markdown convention). */
export function headingLevel(line: string): number {
  const m = /^(#{1,6})\s+/.exec(line);
  return m ? m[1].length : 0;
}

export interface BulletLine {
  /** Display marker: "•" for -, *, • lists; the literal "1."/"2)" etc. */
  marker: string;
  content: string;
  /** Nesting depth from leading indentation (0–3, ~2 spaces per level). */
  indent: number;
  /** Task-list item (`- [ ] …` / `- [x] …`) from Rich Markdown. */
  task?: boolean;
  checked?: boolean;
}

/**
 * List-item detection for display lines: `- item`, `* item`, `• item`
 * and numbered `1. item` / `2) item`. The marker must be followed by
 * whitespace, so an italic-led line (`*emphasis* …`) or a negative
 * number (`-5%`) is never mistaken for a list item. Model output
 * reaches the app with literal `*`/`-` markers (device report:
 * "it's showing *") — the renderer swaps in a real bullet with a
 * hanging indent instead of echoing the raw marker.
 */
export function bulletLine(line: string): BulletLine | null {
  const bullet = /^(\s*)[-*•]\s+(.*)$/.exec(line);
  if (bullet) {
    const indent = Math.min(3, Math.floor(bullet[1].replace(/\t/g, "  ").length / 2));
    const task = /^\[( |x|X)\]\s+(.*)$/.exec(bullet[2]);
    if (task) {
      return { marker: "•", content: task[2], indent, task: true, checked: task[1].toLowerCase() === "x" };
    }
    return { marker: "•", content: bullet[2], indent };
  }
  const numbered = /^(\s*)(\d{1,3}[.)])\s+(.*)$/.exec(line);
  if (numbered) {
    return {
      marker: numbered[2],
      content: numbered[3],
      indent: Math.min(3, Math.floor(numbered[1].length / 2)),
    };
  }
  return null;
}

/**
 * Streaming word-tail fade: the newest word renders at 0.4 opacity
 * and solidifies as more words land behind it (8 words to full).
 * Static per-position opacity (no animation clock), so it is safe
 * under list recycling and reduced-motion users (the screen can
 * simply not pass `streaming`).
 */
export interface StreamingToken {
  text: string;
  span: InlineSpan;
  /** Word tokens this token represents (0 for whitespace). */
  words: number;
}

/**
 * Split spans into renderable streaming tokens: words + whitespace
 * runs, each carrying its source span. Spoiler spans stay whole
 * (one tap target, words counted for fade positioning) — splitting
 * them would reveal a spoiler word-by-word mid-stream.
 */
export function streamingWordTokens(spans: InlineSpan[]): StreamingToken[] {
  const out: StreamingToken[] = [];
  for (const s of spans) {
    if (s.spoiler) {
      out.push({ text: s.text, span: s, words: (s.text.match(/\S+/g) ?? []).length });
      continue;
    }
    for (const part of s.text.match(/\S+|\s+/g) ?? []) {
      out.push({ text: part, span: s, words: /\S/.test(part) ? 1 : 0 });
    }
  }
  return out;
}

export function tailFadeOpacity(wordsFromEnd: number): number {
  if (wordsFromEnd >= 8) return 1;
  return Math.min(1, 0.4 + Math.max(0, wordsFromEnd) * 0.085);
}

/**
 * Index of the last line carrying content, skipping trailing empty
 * lines. Streamed text usually ends with the chunk's newline, so
 * the literal last element is "" — the fade must target the last
 * CONTENT line or it applies to nothing.
 */
export function lastContentLineIndex(lines: string[]): number {
  let i = lines.length - 1;
  while (i > 0 && lines[i] === "") i -= 1;
  return Math.max(0, i);
}

/** Horizontal divider line (`---`, `***`, `___`): Rich Markdown `<hr>`. */
export function isDividerLine(line: string): boolean {
  return /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

/** Blockquote content for `> quoted` lines, else null. */
export function blockquoteContent(line: string): string | null {
  const m = /^\s*>\s?(.*)$/.exec(line);
  return m ? m[1] : null;
}

/**
 * Whole-line citation markers the model echoes from its prompt
 * instructions (seen on device: a bare `【EVIDENCE】` line between
 * the answer and the sources footer). Display-only strip: real
 * source lines never consist solely of the marker.
 */
export function isEvidenceMarkerLine(line: string): boolean {
  const t = line.trim();
  return t === "【EVIDENCE】" || /^\[EVIDENCE[^\]]*\]$/.test(t);
}

/**
 * Split a pipe-delimited table row into cells, or null when the line
 * is not a row (needs ≥2 cells after trimming outer pipes). Used to
 * promote pipe-rows that arrive inside code blocks (models fence
 * wide tables; without a separator row the backend parser leaves
 * them as code) into a real divided table at render time.
 */
export function pipeRowCells(line: string): string[] | null {
  if (!line.includes("|")) return null;
  const cells = line.trim().split("|").map((c) => c.trim());
  if (cells[0] === "") cells.shift();
  if (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
  return cells.length >= 2 ? cells : null;
}

/** Markdown separator row (`| --- | :---: |`): header/body divider. */
export function isTableSeparatorLine(line: string): boolean {
  const cells = pipeRowCells(line);
  return cells !== null && cells.every((c) => /^:?-{1,}:?$/.test(c));
}

/** Visible text of a cell with markdown markers stripped (measure-only). */
function measuredCellText(cell: string): string {
  return cell
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*`~^]|~~|\|\||==|__/g, "");
}

/**
 * Natural column widths (dp) for chat tables, Telegram-style: cells
 * keep readable widths and a table wider than the bubble scrolls
 * sideways instead of crushing every column into the bubble (device
 * report: a 4-column metrics table was unreadable squeezed, while
 * Telegram expands it swipeably). When the natural total fits the
 * available width, columns scale up proportionally to fill it.
 *
 * Per column: desired line length grows sqrt-damped with the longest
 * cell (capped at 34 chars ≈ prose at ~220dp), floored at the longest
 * word so words like "December" / "2026" never break mid-token.
 * `availableWidth` is the OUTER width (row padding + gaps included);
 * the caller adds padding/gaps around the returned cell widths.
 */
export const TABLE_ROW_PADDING_X = 10;
export const TABLE_COLUMN_GAP = 12;

export function tableColumnWidths(
  rows: readonly (readonly string[])[],
  availableWidth: number,
): number[] {
  const cols = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (cols === 0) return [];
  const CHAR_W = 6.4; // avg advance at 13.5px Inter
  const CELL_PAD = 16;
  const natural = Array.from({ length: cols }, (_, c) => {
    let longestCell = 0;
    let longestWord = 0;
    for (const row of rows) {
      const raw = row[c];
      if (!raw) continue;
      const text = measuredCellText(raw);
      if (text.length > longestCell) longestCell = text.length;
      for (const word of text.split(/\s+/)) {
        if (word.length > longestWord) longestWord = word.length;
      }
    }
    // Prose cap 34 chars, but the longest-word floor may exceed it
    // (up to 48) so long tokens (URLs, hashes) stay unbroken.
    const desiredChars = Math.max(
      Math.min(longestWord + 2, 48),
      Math.min(34, Math.ceil(Math.sqrt(longestCell) * 3.4)),
    );
    return desiredChars * CHAR_W + CELL_PAD;
  });
  const budget =
    availableWidth - TABLE_ROW_PADDING_X * 2 - TABLE_COLUMN_GAP * Math.max(0, cols - 1);
  const sum = natural.reduce((a, b) => a + b, 0);
  if (budget <= 0 || sum >= budget) return natural;
  const scale = budget / sum;
  return natural.map((w) => w * scale);
}
