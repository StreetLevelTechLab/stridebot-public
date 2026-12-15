import { describe, expect, it } from "vitest";
import { inboxKindIcon, inboxKindLabel, scheduledStripState } from "./inbox";

describe("scheduledStripState", () => {
  const base = { pendingCount: 0, pendingLength: 0, latestMeta: "", latestTitle: "" };

  it("idle: compact logo-only pill, schedule-check label", () => {
    const s = scheduledStripState({ ...base, sending: false });
    expect(s).toEqual({
      expanded: false,
      text: "",
      accessibilityLabel: "Scheduled updates. No pending updates. Activate to check your schedule",
    });
  });

  it("working: compact Working… pill wins over pending", () => {
    const s = scheduledStripState({
      sending: true,
      pendingCount: 3,
      pendingLength: 3,
      latestMeta: "CPI prints below consensus · 12m ago",
      latestTitle: "CPI prints below consensus",
    });
    expect(s.expanded).toBe(false);
    expect(s.text).toBe("Working…");
    expect(s.accessibilityLabel).toBe("StrideBot is working");
  });

  it("one pending: expanded preview with singular label", () => {
    const s = scheduledStripState({
      sending: false,
      pendingCount: 1,
      pendingLength: 1,
      latestMeta: "CPI prints below consensus · 12m ago",
      latestTitle: "CPI prints below consensus",
    });
    expect(s.expanded).toBe(true);
    expect(s.text).toBe("CPI prints below consensus · 12m ago");
    expect(s.accessibilityLabel).toBe(
      "Scheduled update: CPI prints below consensus. Activate to choose one to view",
    );
  });

  it("many pending: expanded with count label", () => {
    const s = scheduledStripState({
      sending: false,
      pendingCount: 3,
      pendingLength: 3,
      latestMeta: "CPI prints below consensus · 12m ago",
      latestTitle: "CPI prints below consensus",
    });
    expect(s.expanded).toBe(true);
    expect(s.text).toBe("CPI prints below consensus · 12m ago");
    expect(s.accessibilityLabel).toBe("3 scheduled updates. Activate to choose one to view");
  });

  it("badge/fetch mismatch: expanded generic count, panel label", () => {
    const two = scheduledStripState({ sending: false, pendingCount: 2, pendingLength: 0, latestMeta: "", latestTitle: "" });
    expect(two.expanded).toBe(true);
    expect(two.text).toBe("2 scheduled updates");
    expect(two.accessibilityLabel).toBe("2 scheduled updates. Activate to choose one to view");
    const one = scheduledStripState({ sending: false, pendingCount: 1, pendingLength: 0, latestMeta: "", latestTitle: "" });
    expect(one.text).toBe("1 scheduled update");
  });
});

describe("inboxKindIcon", () => {
  it("maps known kinds to distinct glyphs", () => {
    const icons = ["alert", "brief", "track", "update"].map(inboxKindIcon);
    expect(new Set(icons).size).toBe(icons.length);
    expect(inboxKindIcon("alert")).toContain("alert");
    expect(inboxKindIcon("brief")).toContain("newspaper");
    expect(inboxKindIcon("track")).toContain("trending-up");
  });

  it("falls back to mail for unknown kinds", () => {
    expect(inboxKindIcon("something-new")).toBe("mail-outline");
    expect(inboxKindIcon("")).toBe("mail-outline");
  });
});

describe("inboxKindLabel", () => {
  it("names meaningful kinds", () => {
    expect(inboxKindLabel("alert")).toBe("Alert");
    expect(inboxKindLabel("brief")).toBe("Brief");
    expect(inboxKindLabel("track")).toBe("Track");
  });

  it("hides the plumbing kind and unknowns", () => {
    expect(inboxKindLabel("update")).toBeNull();
    expect(inboxKindLabel("nope")).toBeNull();
  });
});
