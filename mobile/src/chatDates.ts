// Pure date/time helpers for chat message furniture: per-message
// times, day separators, the scrolling date pill, and the
// unseen-messages ("New") divider. All timestamps are epoch
// milliseconds in local time; unknown timestamps render nothing.

/** Parse an ISO string (or epoch-ms number) to epoch ms, else null. */
export function parseMessageTs(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** Clock time for a message caption, e.g. "14:32" (locale hour cycle). */
export function formatMessageTime(ts: number): string {
  const d = new Date(ts);
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(d);
  } catch {
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }
}

export function isSameLocalDay(a: number, b: number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
}

/** "Today" / "Yesterday" / "15 Dec 2026" style label for a day. */
export function dayLabel(ts: number, nowTs: number = Date.now()): string {
  if (isSameLocalDay(ts, nowTs)) return "Today";
  const yesterday = new Date(nowTs);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameLocalDay(ts, yesterday.getTime())) return "Yesterday";
  try {
    return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(new Date(ts));
  } catch {
    const d = new Date(ts);
    return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
  }
}

/**
 * Separator label to show above a message, or null when it shares
 * the previous message's local day (or its timestamp is unknown).
 */
export function daySeparatorLabel(
  prevTs: number | null | undefined,
  ts: number | null | undefined,
  nowTs: number = Date.now(),
): string | null {
  if (ts == null) return null;
  if (prevTs != null && isSameLocalDay(prevTs, ts)) return null;
  return dayLabel(ts, nowTs);
}

/** Newest timestamp among messages (0 when none are known). */
export function maxMessageTs(messages: readonly { ts?: number | null }[]): number {
  let max = 0;
  for (const m of messages) {
    if (m.ts != null && m.ts > max) max = m.ts;
  }
  return max;
}

/**
 * Index of the first message newer than `unseenSince` (the persisted
 * last-seen watermark), or -1. A zero watermark (first run) means
 * nothing counts as unseen — existing history is not all "new".
 */
export function firstUnseenIndex(messages: readonly { ts?: number | null }[], unseenSince: number): number {
  if (!unseenSince || unseenSince <= 0) return -1;
  return messages.findIndex((m) => m.ts != null && m.ts > unseenSince);
}
