// Stress tests for the Phase 5 review-fix batch (mobile side).
// Kept bounded (<10s) so CI runs them with the unit suite: the goal
// is catching race/atomicity regressions at volume, not soak time.

import { SseParser } from "@stridebot/contract/chat";
import { isGrantLive } from "@stridebot/contract/session";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDebounced } from "./debounce";

const asyncStore = new Map<string, string>();

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-crypto", () => ({
  randomUUID: () => "00000000-0000-4000-8000-000000000001",
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => {
      await new Promise((r) => setTimeout(r, 0));
      return asyncStore.get(k) ?? null;
    },
    setItem: async (k: string, v: string) => {
      await new Promise((r) => setTimeout(r, 0));
      asyncStore.set(k, v);
    },
  },
}));

import { loadUiState, saveUiState } from "./storage";

describe("stress: saveUiState serialization under hammering", () => {
  beforeEach(() => asyncStore.clear());

  it("600 concurrent patches: no lost updates, final draft is the last write", async () => {
    const patches: Promise<void>[] = [];
    for (let i = 0; i < 600; i++) {
      patches.push(saveUiState({ chatDraft: `draft-${i}` }));
      if (i % 100 === 0) patches.push(saveUiState({ mode: i % 200 === 0 ? "app" : "chat", appScreen: "home" }));
    }
    const started = Date.now();
    await Promise.all(patches);
    const elapsed = Date.now() - started;
    const state = await loadUiState();
    expect(state.chatDraft).toBe("draft-599");
    expect(state.mode).toBeDefined();
    expect(state.appScreen).toBe("home");
    // Serialized queue: should complete in roughly serialized time, not
    // blow up quadratically from read-modify-write contention retries.
    expect(elapsed).toBeLessThan(20_000);
  });
});

describe("stress: SSE parser chunk-boundary hammer", () => {
  it("2000 events in random slices parse identically to whole-buffer", () => {
    const events: string[] = [];
    for (let i = 0; i < 2000; i++) {
      events.push(`event: delta\ndata: {"type":"delta","text":"chunk-${i}-héllo-🌐"}\n\n`);
    }
    events.push('event: done\ndata: {"type":"done","message_id":"9f1c2ab34d5e6f708192a3b4c5d6e7f8","text":"end","blocks":[]}\n\n');
    const wire = events.join("");

    const whole = new SseParser().push(wire);
    expect(whole).toHaveLength(2001);

    // Deterministic pseudo-random slice sizes (LCG) — reproducible.
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const parser = new SseParser();
    const drip: unknown[] = [];
    let pos = 0;
    while (pos < wire.length) {
      const step = 1 + Math.floor(rand() * 97);
      drip.push(...parser.push(wire.slice(pos, pos + step)));
      pos += step;
    }
    drip.push(...parser.finish());
    expect(drip).toEqual(whole);
    const last = drip[drip.length - 1] as { type: string; message_id?: string };
    expect(last.type).toBe("done");
    expect(last.message_id).toBe("9f1c2ab34d5e6f708192a3b4c5d6e7f8");
  });
});

describe("stress: isGrantLive churn", () => {
  it("100k evaluations match the reference boundary", () => {
    let mismatches = 0;
    for (let i = 0; i < 100_000; i++) {
      const expiresAt = 1_000_000 + i * 7;
      const now = 1_000_000 + ((i * 37) % 1000);
      const expected = expiresAt > now + 30;
      if (isGrantLive({ token: "t", expiresAt }, now) !== expected) mismatches++;
    }
    expect(mismatches).toBe(0);
  });
});

describe("stress: debounce burst", () => {
  it("10k calls coalesce to one trailing invocation", () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn();
      const debounced = createDebounced(fn, 300);
      for (let i = 0; i < 10_000; i++) debounced(i);
      vi.advanceTimersByTime(300);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith(9999);
    } finally {
      vi.useRealTimers();
    }
  });
});
