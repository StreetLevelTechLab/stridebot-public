// Connectivity helper: NetInfo is fully mocked (network.ts lazy-loads
// it, so the mock only matters once the helper imports it).

import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (state: { isConnected?: boolean | null; isInternetReachable?: boolean | null }) => void;

const netMock = vi.hoisted(() => ({
  listener: null as Listener | null,
  unsubscribed: 0,
  fetchState: { isConnected: true, isInternetReachable: true } as {
    isConnected?: boolean | null;
    isInternetReachable?: boolean | null;
  },
}));

vi.mock("@react-native-community/netinfo", () => ({
  default: {
    addEventListener: (cb: Listener) => {
      netMock.listener = cb;
      return () => {
        netMock.unsubscribed++;
        netMock.listener = null;
      };
    },
    fetch: async () => netMock.fetchState,
    refresh: async () => netMock.fetchState,
  },
}));

const tick = () => new Promise((r) => setTimeout(r, 0));

async function loadNetwork() {
  vi.resetModules();
  return import("./network");
}

describe("network", () => {
  beforeEach(() => {
    netMock.listener = null;
    netMock.unsubscribed = 0;
    vi.resetModules();
  });

  it("isOnlineState treats only an explicit false as offline", async () => {
    const { isOnlineState } = await loadNetwork();
    expect(isOnlineState(null)).toBe(true);
    expect(isOnlineState(undefined)).toBe(true);
    expect(isOnlineState({})).toBe(true);
    expect(isOnlineState({ isConnected: true, isInternetReachable: true })).toBe(true);
    expect(isOnlineState({ isConnected: null, isInternetReachable: null })).toBe(true);
    expect(isOnlineState({ isConnected: false })).toBe(false);
    expect(isOnlineState({ isInternetReachable: false })).toBe(false);
    expect(isOnlineState({ isConnected: true, isInternetReachable: false })).toBe(false);
  });

  it("subscribeToNetwork forwards changes and unsubscribes cleanly", async () => {
    const { subscribeToNetwork } = await loadNetwork();
    const seen: boolean[] = [];
    const unsub = subscribeToNetwork((o) => seen.push(o));
    await tick();
    await tick();
    expect(netMock.listener).not.toBeNull();
    netMock.listener!({ isConnected: false, isInternetReachable: false });
    netMock.listener!({ isConnected: true, isInternetReachable: true });
    expect(seen).toEqual([false, true]);
    unsub();
    expect(netMock.unsubscribed).toBe(1);
    // Post-unsubscribe emissions never reach the callback.
    netMock.listener?.({ isConnected: false });
    expect(seen).toEqual([false, true]);
  });

  it("web fallback: window offline/online events refetch NetInfo state", async () => {
    const handlers = new Map<string, () => void>();
    const fakeWindow = {
      addEventListener: (type: string, cb: () => void) => handlers.set(type, cb),
      removeEventListener: (type: string) => handlers.delete(type),
    };
    (globalThis as { window?: unknown }).window = fakeWindow;
    try {
      const { subscribeToNetwork } = await loadNetwork();
      const seen: boolean[] = [];
      const unsub = subscribeToNetwork((o) => seen.push(o));
      await tick();
      expect(handlers.has("offline")).toBe(true);
      expect(handlers.has("online")).toBe(true);

      netMock.fetchState = { isConnected: false, isInternetReachable: false };
      handlers.get("offline")!();
      await tick();
      await tick();
      expect(seen).toEqual([false]);

      netMock.fetchState = { isConnected: true, isInternetReachable: true };
      handlers.get("online")!();
      await tick();
      await tick();
      expect(seen).toEqual([false, true]);

      unsub();
      expect(handlers.size).toBe(0);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });
});
