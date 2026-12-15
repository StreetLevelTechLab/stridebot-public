import { describe, expect, it } from "vitest";
import { applyPrefsPatch, canMergeWithEmail, DEFAULT_BRIEF, isMergedAccount, isPremiumTier, isTimezoneGroupExpanded, isValidCustomTimezone, stepBriefingHour, timezoneRegionFor } from "./prefs";
import type { SettingsResponse } from "@stridebot/contract/types";

const base = (): SettingsResponse => ({
  ok: true,
  timezone: "Africa/Lagos",
  brief: { ...DEFAULT_BRIEF },
  currency: "USD",
});

describe("applyPrefsPatch", () => {
  it("plain patches merge without touching brief", () => {
    const prev = base();
    const next = applyPrefsPatch(prev, { currency: "NGN" });
    expect(next.currency).toBe("NGN");
    expect(next.brief).toBe(prev.brief);
    expect(next.timezone).toBe("Africa/Lagos");
  });

  it("briefing_time syncs into brief (wire key + UI field stay consistent)", () => {
    const prev = base();
    const next = applyPrefsPatch(prev, { briefing_time: 9 });
    expect(next.brief?.briefing_time).toBe(9);
    expect(next.brief?.show_watchlist).toBe(true); // defaults preserved
  });

  it("briefing_time null clears to default while keeping section toggles", () => {
    const prev: SettingsResponse = { ...base(), brief: { ...DEFAULT_BRIEF, show_watchlist: false, briefing_time: 21 } };
    const next = applyPrefsPatch(prev, { briefing_time: null });
    expect(next.brief?.briefing_time).toBeNull();
    expect(next.brief?.show_watchlist).toBe(false); // untouched toggle preserved
  });

  it("briefing_time over missing brief fills web defaults", () => {
    const prev: SettingsResponse = { ...base(), brief: null };
    const next = applyPrefsPatch(prev, { briefing_time: 6 });
    expect(next.brief).toMatchObject({ show_market_snapshot: true, briefing_time: 6 });
  });

  it("does not mutate the previous settings object", () => {
    const prev = base();
    applyPrefsPatch(prev, { briefing_time: 3, currency: "EUR" });
    expect(prev.brief?.briefing_time).toBeUndefined();
    expect(prev.currency).toBe("USD");
  });
});

describe("stepBriefingHour", () => {
  it("wraps around midnight in both directions", () => {
    expect(stepBriefingHour(23, 1)).toBe(0);
    expect(stepBriefingHour(0, -1)).toBe(23);
    expect(stepBriefingHour(7, 1)).toBe(8);
    expect(stepBriefingHour(7, -1)).toBe(6);
  });

  it("null/undefined start from the 07:00 default", () => {
    expect(stepBriefingHour(null, 1)).toBe(8);
    expect(stepBriefingHour(undefined, -1)).toBe(6);
    expect(stepBriefingHour(null, 0)).toBe(7);
  });
});

describe("isValidCustomTimezone", () => {
  it("accepts IANA shapes and UTC", () => {
    expect(isValidCustomTimezone("Africa/Lagos")).toBe(true);
    expect(isValidCustomTimezone("Europe/London")).toBe(true);
    expect(isValidCustomTimezone("America/Port-au-Prince")).toBe(true);
    expect(isValidCustomTimezone("UTC")).toBe(true);
    expect(isValidCustomTimezone("  Africa/Lagos  ")).toBe(true);
  });

  it("rejects shapes the backend would silently ignore", () => {
    expect(isValidCustomTimezone("Lagos")).toBe(false);
    expect(isValidCustomTimezone("")).toBe(false);
    expect(isValidCustomTimezone("America/New York")).toBe(false);
    expect(isValidCustomTimezone("Africa /Lagos")).toBe(false);
    expect(isValidCustomTimezone("GMT+3")).toBe(false);
  });
});

describe("canMergeWithEmail", () => {
  it("offers email-proof merge only on Telegram-linked accounts", () => {
    expect(canMergeWithEmail({ telegram_linked: true })).toBe(true);
    expect(canMergeWithEmail({ telegram_linked: false })).toBe(false);
  });

  it("hides it once the Telegram account has its own email linked", () => {
    expect(canMergeWithEmail({ telegram_linked: true, email: "a@b.co" })).toBe(false);
    expect(canMergeWithEmail({ telegram_linked: true, email: null })).toBe(true);
    expect(canMergeWithEmail({ telegram_linked: true, email: "" })).toBe(true);
  });

  it("hides it while identities are unknown", () => {
    expect(canMergeWithEmail(null)).toBe(false);
    expect(canMergeWithEmail(undefined)).toBe(false);
  });
});

describe("isMergedAccount", () => {
  it("true only when Telegram and email are both linked", () => {
    expect(isMergedAccount({ telegram_linked: true, email: "a@b.co" })).toBe(true);
    expect(isMergedAccount({ telegram_linked: true, email: null })).toBe(false);
    expect(isMergedAccount({ telegram_linked: true, email: "" })).toBe(false);
    expect(isMergedAccount({ telegram_linked: false, email: "a@b.co" })).toBe(false);
    expect(isMergedAccount({ telegram_linked: false })).toBe(false);
  });

  it("false while identities are unknown", () => {
    expect(isMergedAccount(null)).toBe(false);
    expect(isMergedAccount(undefined)).toBe(false);
  });
});

describe("isPremiumTier", () => {
  it("premium and admin are paid (no subscribe upsell)", () => {
    expect(isPremiumTier("premium")).toBe(true);
    expect(isPremiumTier("admin")).toBe(true);
  });

  it("free/unknown tiers are not", () => {
    expect(isPremiumTier("free")).toBe(false);
    expect(isPremiumTier("scheduler")).toBe(false);
    expect(isPremiumTier(null)).toBe(false);
    expect(isPremiumTier(undefined)).toBe(false);
    expect(isPremiumTier("")).toBe(false);
  });
});

describe("timezone continent collapse", () => {
  const groups = [
    { region: "Africa", options: [{ value: "Africa/Lagos" }, { value: "Africa/Cairo" }] },
    { region: "Europe", options: [{ value: "Europe/London" }] },
    { region: "UTC", options: [{ value: "UTC" }] },
  ];

  it("timezoneRegionFor finds the containing region", () => {
    expect(timezoneRegionFor("Africa/Lagos", groups)).toBe("Africa");
    expect(timezoneRegionFor("UTC", groups)).toBe("UTC");
    expect(timezoneRegionFor("Mars/Olympus", groups)).toBeNull();
    expect(timezoneRegionFor(null, groups)).toBeNull();
    expect(timezoneRegionFor(undefined, groups)).toBeNull();
  });

  it("defaults: only the current zone's region is expanded", () => {
    expect(isTimezoneGroupExpanded("Africa", {}, "Africa", false)).toBe(true);
    expect(isTimezoneGroupExpanded("Europe", {}, "Africa", false)).toBe(false);
    expect(isTimezoneGroupExpanded("Europe", {}, null, false)).toBe(false);
  });

  it("explicit toggles override the default both ways", () => {
    expect(isTimezoneGroupExpanded("Africa", { Africa: false }, "Africa", false)).toBe(false);
    expect(isTimezoneGroupExpanded("Europe", { Europe: true }, "Africa", false)).toBe(true);
  });

  it("searching force-expands every group", () => {
    expect(isTimezoneGroupExpanded("Europe", { Europe: false }, "Africa", true)).toBe(true);
    expect(isTimezoneGroupExpanded("UTC", {}, null, true)).toBe(true);
  });
});
