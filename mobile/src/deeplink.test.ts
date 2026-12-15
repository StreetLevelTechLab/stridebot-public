import { describe, expect, it } from "vitest";
import { parseDeepLink, routeFromNotificationData } from "./deeplink";

describe("parseDeepLink", () => {
  it("routes chat and app screens", () => {
    expect(parseDeepLink("stridebot://chat")).toEqual({ mode: "chat" });
    expect(parseDeepLink("stridebot://app")).toEqual({ mode: "app", screen: "home" });
    expect(parseDeepLink("stridebot://app/portfolio")).toEqual({ mode: "app", screen: "portfolio" });
    expect(parseDeepLink("stridebot://app/leaderboard")).toEqual({ mode: "app", screen: "leaderboard" });
    expect(parseDeepLink("stridebot:///app/settings")).toEqual({ mode: "app", screen: "settings" });
    // Legacy alias: the Inbox tab was removed; old inbox links land in chat.
    expect(parseDeepLink("stridebot://app/inbox")).toEqual({ mode: "chat" });
    expect(parseDeepLink("https://x.example/app/inbox")).toEqual({ mode: "chat" });
  });

  it("carries a chat prefill message", () => {
    expect(parseDeepLink("stridebot://chat?message=What+is+BTC%3F")).toEqual({
      mode: "chat",
      prefill: "What is BTC?",
    });
  });

  it("clamps an oversized prefill to the chat endpoint's 4000-char limit", () => {
    const huge = "x".repeat(10_000);
    const route = parseDeepLink(`stridebot://chat?message=${huge}`);
    expect(route?.mode).toBe("chat");
    if (route?.mode === "chat") expect(route.prefill).toHaveLength(4000);
  });

  it("keeps the prefill on the empty-host (stridebot:///chat) form too", () => {
    expect(parseDeepLink("stridebot:///chat?message=hi+there")).toEqual({ mode: "chat", prefill: "hi there" });
  });

  it("accepts https universal-link paths", () => {
    expect(parseDeepLink("https://app.stridebot.example/app/portfolio")).toEqual({ mode: "app", screen: "portfolio" });
    expect(parseDeepLink("https://app.stridebot.example/chat?message=hi")).toEqual({ mode: "chat", prefill: "hi" });
    expect(parseDeepLink("https://app.stridebot.example/")).toBeNull();
  });

  it("falls back to home for unknown screens, null for foreign URLs", () => {
    expect(parseDeepLink("stridebot://app/admin")).toEqual({ mode: "app", screen: "home" });
    expect(parseDeepLink("https://stridebot-miniapp.example.com/some/page")).toBeNull();
    expect(parseDeepLink("not a url")).toBeNull();
    expect(parseDeepLink(null)).toBeNull();
    expect(parseDeepLink(undefined)).toBeNull();
    expect(parseDeepLink("stridebot://unknown")).toBeNull();
  });
});

describe("routeFromNotificationData", () => {
  it("routes a well-formed payload route through the deep-link parser", () => {
    // Legacy inbox push routes land in chat (pending deliveries surface there).
    expect(routeFromNotificationData({ route: "stridebot://app/inbox" })).toEqual({ mode: "chat" });
    expect(routeFromNotificationData({ route: "stridebot://app/portfolio" })).toEqual({
      mode: "app",
      screen: "portfolio",
    });
    expect(routeFromNotificationData({ url: "stridebot://chat?message=hi" })).toEqual({
      mode: "chat",
      prefill: "hi",
    });
  });

  it("falls back to chat for missing/malformed/foreign payloads", () => {
    const chat = { mode: "chat" } as const;
    expect(routeFromNotificationData(null)).toEqual(chat);
    expect(routeFromNotificationData(undefined)).toEqual(chat);
    expect(routeFromNotificationData("stridebot://app/portfolio")).toEqual(chat);
    expect(routeFromNotificationData({})).toEqual(chat);
    expect(routeFromNotificationData({ route: 42 })).toEqual(chat);
    expect(routeFromNotificationData({ route: "" })).toEqual(chat);
    expect(routeFromNotificationData({ route: "javascript:alert(1)" })).toEqual(chat);
    expect(routeFromNotificationData({ route: "https://evil.example/phish" })).toEqual(chat);
  });

  it("prefers route over url and skips an unparseable route", () => {
    expect(routeFromNotificationData({ route: "garbage", url: "stridebot://app/insights" })).toEqual({
      mode: "app",
      screen: "insights",
    });
  });
});

