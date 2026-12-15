import { describe, expect, it } from "vitest";
import { DOCK_TABS } from "./dock";
import type { AppScreen } from "./deeplink";

describe("DOCK_TABS", () => {
  it("covers every AppScreen exactly once", () => {
    const screens: AppScreen[] = ["home", "insights", "portfolio", "leaderboard", "settings"];
    expect(DOCK_TABS.map((t) => t.screen).sort()).toEqual([...screens].sort());
    expect(new Set(DOCK_TABS.map((t) => t.screen)).size).toBe(DOCK_TABS.length);
  });

  it("uses web-parity labels (Wallet/Boards, not Portfolio/Ranks)", () => {
    const byScreen = new Map(DOCK_TABS.map((t) => [t.screen, t.label]));
    expect(byScreen.get("portfolio")).toBe("Wallet");
    expect(byScreen.get("leaderboard")).toBe("Boards");
    // No Inbox tab by design (device report): scheduled deliveries
    // surface in chat (status strip / pull panel) only.
    expect(byScreen.has("inbox" as AppScreen)).toBe(false);
  });

  it("every tab has distinct inactive/active icons and a non-empty label", () => {
    for (const tab of DOCK_TABS) {
      expect(tab.label.length).toBeGreaterThan(0);
      expect(tab.icon).toBeTruthy();
      expect(tab.iconActive).toBeTruthy();
      expect(tab.icon).not.toBe(tab.iconActive);
    }
    expect(new Set(DOCK_TABS.map((t) => t.label)).size).toBe(DOCK_TABS.length);
  });
});
