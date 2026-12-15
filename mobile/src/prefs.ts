// Settings preference patch logic (pure; SettingsScreen applies these
// optimistically and rolls back on save failure — web parity).

import type { BriefPrefs, SettingsResponse } from "@stridebot/contract/types";

export const DEFAULT_BRIEF: BriefPrefs = {
  show_market_snapshot: true,
  show_signal_of_day: true,
  show_watchlist: true,
  show_risk_today: true,
};

export const DEFAULT_BRIEF_HOUR = 7;

/**
 * Apply a settings patch locally. briefing_time travels as a top-level
 * wire key (the backend's set_brief_time preserves section toggles)
 * but the UI reads it from `brief` — keep both in sync so the stepper
 * updates immediately and a later section toggle doesn't post stale.
 */
export function applyPrefsPatch(prev: SettingsResponse, patch: Record<string, unknown>): SettingsResponse {
  const next: SettingsResponse = { ...prev, ...(patch as Partial<SettingsResponse>) };
  if ("briefing_time" in patch) {
    next.brief = { ...DEFAULT_BRIEF, ...(prev.brief ?? {}), briefing_time: patch.briefing_time as number | null };
  }
  return next;
}

/** Step the briefing hour with 24h wrap; null means the 07:00 default. */
export function stepBriefingHour(current: number | null | undefined, delta: number): number {
  const base = current ?? DEFAULT_BRIEF_HOUR;
  return ((base + delta) % 24 + 24) % 24;
}

/** Shape check only — the backend ZoneInfo-validates authoritatively. */
export function isValidCustomTimezone(v: string): boolean {
  const trimmed = v.trim();
  return trimmed === "UTC" || /^[A-Za-z_]+\/[A-Za-z0-9_+\-/]+$/.test(trimmed);
}

export interface TimezoneGroupLike {
  region: string;
  options: { value: string }[];
}

/** Region containing a timezone value, or null for custom/unknown zones. */
export function timezoneRegionFor(
  tz: string | null | undefined,
  groups: TimezoneGroupLike[],
): string | null {
  if (!tz) return null;
  for (const g of groups) {
    if (g.options.some((o) => o.value === tz)) return g.region;
  }
  return null;
}

/**
 * Continent-group expand state for the timezone picker: while searching
 * every matching group is open; otherwise an explicit user toggle wins,
 * and untouched groups default to open only for the current zone's region.
 */
export function isTimezoneGroupExpanded(
  region: string,
  overrides: Record<string, boolean>,
  currentRegion: string | null,
  searching: boolean,
): boolean {
  if (searching) return true;
  if (region in overrides) return overrides[region];
  return region === currentRegion;
}

/**
 * Email-proof merge is offered only on a Telegram-linked account
 * that has no email of its own yet: the Telegram account is the
 * survivor (spec §4.2), so merging *in* another account's email
 * inbox only makes sense from that side, and only while this
 * account lacks an email (once both are linked there is no orphan
 * inbox left to merge in — orphans merge via Telegram from their
 * own session). App-only accounts merge via Telegram confirmation
 * instead. The screen additionally reveals the block only after a
 * link attempt shows the address belongs to another account.
 */
export function canMergeWithEmail(
  identities: { telegram_linked: boolean; email?: string | null } | null | undefined,
): boolean {
  return identities?.telegram_linked === true && !identities?.email;
}

/**
 * Already-merged survivor: Telegram AND email both linked to this
 * canonical. The merge *prompt paragraph* ("If you have two
 * StrideBot accounts…"), the acknowledgment checkbox and the
 * Merge-via-Telegram action disappear — there is nothing left to
 * merge in — but the Telegram status row stays visible (link
 * state must remain readable, per product feedback).
 */
export function isMergedAccount(
  identities: { telegram_linked: boolean; email?: string | null } | null | undefined,
): boolean {
  return identities?.telegram_linked === true && !!identities?.email;
}

/**
 * Paid tiers per the backend bootstrap payload: `premium`
 * subscriptions and the `admin` account (backend `get_user_tier`
 * returns "admin" for ADMIN_USER_ID, and every premium gate
 * treats admin as paid). The Settings premium card must show the
 * active state for these tiers — never a Subscribe upsell.
 */
export function isPremiumTier(tier: string | null | undefined): boolean {
  return tier === "premium" || tier === "admin";
}
