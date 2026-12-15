import { beforeEach, describe, expect, it, vi } from "vitest";

// Module-level memory snapshot persists across tests in this file by
// design (it mirrors in-process remount survival); cases that switch
// the session token rely on the owner-mismatch reset in loadChatCache.
const store = new Map<string, string>();
const session = vi.hoisted(() => ({ token: "tok-a" as string | null }));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (k: string) => store.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    removeItem: vi.fn(async (k: string) => {
      store.delete(k);
    }),
  },
}));
vi.mock("./session", () => ({
  sessionManager: {
    peek: () => (session.token ? { token: session.token, expiresAt: 9_999_999_999 } : null),
  },
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algo: string, value: string) => `sha256(${value})`,
}));

import { loadChatCache, rememberChatSnapshot, scheduleChatCacheSave, type CachedChatMessage } from "./chatCache";

const msgs: CachedChatMessage[] = [
  { id: "m1", role: "user", text: "hi", blocks: [], ts: 1000 },
  { id: "m2", role: "assistant", text: "hello", blocks: [{ type: "text", text: "hello" }], ts: 2000 },
];

const flushOwnerBind = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  store.clear();
  session.token = "tok-a";
});

describe("loadChatCache", () => {
  it("returns the in-memory snapshot for the same owner", async () => {
    rememberChatSnapshot(msgs);
    await flushOwnerBind();
    expect(await loadChatCache()).toEqual(msgs);
  });

  it("returns null when there is no session token", async () => {
    rememberChatSnapshot(msgs);
    await flushOwnerBind();
    session.token = null;
    expect(await loadChatCache()).toBeNull();
  });

  it("drops the snapshot when the owner changes (account switch)", async () => {
    rememberChatSnapshot(msgs);
    await flushOwnerBind();
    session.token = "tok-b";
    expect(await loadChatCache()).toBeNull();
    // tok-a no longer matches storage either (owner mismatch on disk).
    session.token = "tok-a";
    expect(await loadChatCache()).toBeNull();
  });

  it("round-trips through AsyncStorage after the debounce window", async () => {
    scheduleChatCacheSave(msgs);
    await new Promise((r) => setTimeout(r, 650));
    const raw = store.get("stridebot-chat-cache-v1");
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw ?? "{}");
    expect(parsed.owner).toBe("sha256(tok-a)");
    // Simulate process death: memory layer is owner-checked, storage
    // is the fallback — loading again yields the persisted copy.
    expect(await loadChatCache()).toEqual(msgs);
  });

  it("sanitizes malformed persisted entries", async () => {
    // Clear the in-memory layer so the load path hits storage.
    rememberChatSnapshot([]);
    await flushOwnerBind();
    store.set(
      "stridebot-chat-cache-v1",
      JSON.stringify({
        owner: "sha256(tok-a)",
        messages: [
          { id: "ok", role: "user", text: "fine", blocks: [], ts: 5, scheduled: true },
          { role: "bogus", text: "no" },
          { role: "user" },
          null,
          "junk",
          { role: "assistant", text: "no blocks", blocks: "x", ts: -1 },
        ],
      }),
    );
    const loaded = await loadChatCache();
    expect(loaded).toHaveLength(2);
    expect(loaded?.[0]).toMatchObject({ id: "ok", role: "user", text: "fine", ts: 5, scheduled: true });
    expect(loaded?.[1]).toMatchObject({ role: "assistant", text: "no blocks" });
    expect(loaded?.[1].ts).toBeUndefined();
    expect(loaded?.[1].blocks).toEqual([]);
  });

  it("caps the snapshot at the newest 100 messages", async () => {
    const many: CachedChatMessage[] = Array.from({ length: 150 }, (_, i) => ({
      id: `m${i}`,
      role: "user" as const,
      text: `t${i}`,
      blocks: [],
      ts: i + 1,
    }));
    rememberChatSnapshot(many);
    await flushOwnerBind();
    const loaded = await loadChatCache();
    expect(loaded).toHaveLength(100);
    expect(loaded?.[0].text).toBe("t50");
    expect(loaded?.[99].text).toBe("t149");
  });
});
