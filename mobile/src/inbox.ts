import type { IoniconName } from "./dock";

/**
 * Inbox kind presentation (pure). The Go scheduler writes kind
 * "update" for every mirrored DM; Python writers use alert/brief.
 * The icon carries the distinction in the UI — the raw kind string
 * ("update") is plumbing, not a label users should see for the
 * common case, so inboxKindLabel returns null there.
 */
const KIND_ICONS: Record<string, IoniconName> = {
  alert: "alert-circle-outline",
  brief: "newspaper-outline",
  digest: "newspaper-outline",
  track: "trending-up-outline",
  update: "notifications-outline",
};

const KIND_LABELS: Record<string, string> = {
  alert: "Alert",
  brief: "Brief",
  digest: "Digest",
  track: "Track",
};

export function inboxKindIcon(kind: string): IoniconName {
  return KIND_ICONS[kind] ?? "mail-outline";
}

/** Human label for kinds worth naming; null for the generic "update". */
export function inboxKindLabel(kind: string): string | null {
  return KIND_LABELS[kind] ?? null;
}

export interface ScheduledStripInput {
  sending: boolean;
  /** Server-truth unread count (max of badge count and fetched rows). */
  pendingCount: number;
  /** Fetched unread rows currently held by the screen. */
  pendingLength: number;
  /** Newest delivery preview ("Title · 12m ago"), or "" when none fetched. */
  latestMeta: string;
  /** Newest delivery title for the accessibility label, or "". */
  latestTitle: string;
}

export interface ScheduledStripState {
  /** Full-width bar vs shrink-wrapped compact pill. */
  expanded: boolean;
  /** Visible label text; "" renders the logo alone. */
  text: string;
  accessibilityLabel: string;
}

/**
 * Scheduled-strip presentation (pure; unit-tested). Shape rules
 * (device report): the pill stays compact around the logo —
 * logo-only when idle, logo + "Working…" while a turn streams —
 * and expands to the full-width bar only when there are scheduled
 * updates to act on. Sending wins over pending (the working state
 * replaces the preview until the turn ends). The badge/fetch
 * mismatch (count > 0, no fetched row) still expands with a
 * generic count label and opens the panel on tap.
 */
export function scheduledStripState(input: ScheduledStripInput): ScheduledStripState {
  const { sending, pendingCount, pendingLength, latestMeta, latestTitle } = input;
  const expanded = !sending && pendingCount > 0;
  const text = sending
    ? "Working…"
    : latestMeta ||
      (pendingCount > 0 ? (pendingCount === 1 ? "1 scheduled update" : `${pendingCount} scheduled updates`) : "");
  const accessibilityLabel = sending
    ? "StrideBot is working"
    : pendingCount === 0
      ? "Scheduled updates. No pending updates. Activate to check your schedule"
      : pendingLength === 1
        ? `Scheduled update: ${latestTitle}. Activate to choose one to view`
        : `${pendingCount} scheduled updates. Activate to choose one to view`;
  return { expanded, text, accessibilityLabel };
}
