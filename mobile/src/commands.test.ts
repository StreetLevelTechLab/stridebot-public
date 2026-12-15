import { describe, expect, it } from "vitest";
import { filterCommands, pickCommandCompletion } from "./commands";

describe("pickCommandCompletion", () => {
  it("completes the first match for bare prefixes", () => {
    expect(pickCommandCompletion("/")).toBe("/crypto BTC ");
    expect(pickCommandCompletion("/c")).toBe("/crypto BTC ");
    expect(pickCommandCompletion("/po")).toBe("/portfolio ");
    expect(pickCommandCompletion("/track")).toBe("/track ");
  });

  it("returns null once args are typed (Enter sends)", () => {
    expect(pickCommandCompletion("/crypto BTC")).toBeNull();
    expect(pickCommandCompletion("/crypto ")).toBeNull();
    expect(pickCommandCompletion("/track gold")).toBeNull();
  });

  it("returns null for non-commands and unmatched prefixes", () => {
    expect(pickCommandCompletion("hello")).toBeNull();
    expect(pickCommandCompletion("")).toBeNull();
    expect(pickCommandCompletion("/zzz")).toBeNull();
  });
});

describe("filterCommands", () => {
  it("empty only when draft doesn't start with /", () => {
    expect(filterCommands("hello")).toEqual([]);
    expect(filterCommands("")).toEqual([]);
  });

  it("bare slash lists everything", () => {
    expect(filterCommands("/").length).toBeGreaterThan(5);
  });

  it("prefix-matches the command word, case-insensitively", () => {
    expect(filterCommands("/po").map((s) => s.command)).toEqual(["/portfolio"]);
    expect(filterCommands("/TR").map((s) => s.command)).toEqual(["/track "]);
    expect(filterCommands("/zzz")).toEqual([]);
  });

  it("matches on the first word only (args don't filter)", () => {
    expect(filterCommands("/crypto ETH").map((s) => s.command)).toEqual(["/crypto BTC"]);
  });

  it("palette only suggests real Telegram commands (no /insights, no /brief)", () => {
    const all = filterCommands("/").map((s) => s.command);
    expect(all).not.toContain("/insights");
    expect(all).not.toContain("/brief");
    expect(all).toContain("/track ");
    expect(all).toContain("/alert ");
    // Every palette command word must exist in the Telegram registry
    // (bot/lifecycle/commands.py FREE+PREMIUM). /price and /watchlist
    // do not — the registry has /crypto and /watch.
    const telegramCommands = new Set([
      "start", "help", "crypto", "marketupdate", "watch", "polymarket", "alert", "news",
      "premium", "redeem", "forex", "clear", "about", "regime", "narratives", "intel",
      "simulate", "myusage", "settings", "stock", "myid", "forget", "privacy", "track",
      "research", "secretary", "myplan", "portfolio",
    ]);
    for (const suggestion of all) {
      const word = suggestion.slice(1).split(/\s/)[0];
      expect(telegramCommands.has(word)).toBe(true);
    }
  });

  it("palette is exactly the real Telegram command set", () => {
    expect(filterCommands("/").map((s) => s.command)).toEqual([
      "/crypto BTC",
      "/track ",
      "/watch list",
      "/portfolio",
      "/news",
      "/alert ",
      "/help",
    ]);
  });

  it("removed commands don't even prefix-match", () => {
    expect(filterCommands("/br")).toEqual([]);
    expect(filterCommands("/in")).toEqual([]);
    expect(filterCommands("/insights")).toEqual([]);
    expect(filterCommands("/brief")).toEqual([]);
  });
});

describe("server catalog suggestions", () => {
  const catalog = [
    { command: "/crypto ", label: "Crypto price and AI analysis" },
    { command: "/research ", label: "Deep research on market topics", locked: true },
    { command: "/watch list", label: "Add, view, remove watchlist items" },
  ];

  it("filters and completes against the provided list", () => {
    expect(filterCommands("/", catalog)).toEqual(catalog);
    expect(filterCommands("/res", catalog)).toEqual([catalog[1]]);
    expect(pickCommandCompletion("/r", catalog)).toBe("/research ");
    expect(pickCommandCompletion("/crypto", catalog)).toBe("/crypto ");
  });

  it("locked entries stay visible (server gate answers on send)", () => {
    const hits = filterCommands("/re", catalog);
    expect(hits).toHaveLength(1);
    expect(hits[0].locked).toBe(true);
  });
});
