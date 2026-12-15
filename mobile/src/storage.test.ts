// Native storage branch: SecureStore persistence + serialized
// saveUiState read-modify-write (the race the queue fixes).
// react-native/securestore/async-storage are fully mocked so this
// runs in node without loading RN's Flow sources.

import { beforeEach, describe, expect, it, vi } from "vitest";

const asyncStore = new Map<string, string>();
const secureStore = new Map<string, string>();

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
const cryptoCounter = vi.hoisted(() => ({ n: 0 }));
vi.mock("expo-crypto", () => ({
  randomUUID: () => {
    cryptoCounter.n += 1;
    return `00000000-0000-4000-8000-${String(cryptoCounter.n).padStart(12, "0")}`;
  },
}));
const secureOpts: { set?: unknown; get?: unknown } = {};
const boundKeys = new Set<string>();
const mockConstants = vi.hoisted(() => ({ executionEnvironment: "bare" as string }));
vi.mock("expo-constants", () => ({ default: mockConstants }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string, opts?: { requireAuthentication?: boolean }) => {
    secureOpts.get = opts;
    // Real ACL behaviour: a bound item refuses plain reads.
    if (boundKeys.has(k) && !opts?.requireAuthentication) {
      throw new Error("interaction not allowed");
    }
    return secureStore.get(k) ?? null;
  },
  setItemAsync: async (k: string, v: string, opts?: { requireAuthentication?: boolean }) => {
    secureOpts.set = opts;
    await new Promise((r) => setTimeout(r, 2)); // widen the race window
    secureStore.set(k, v);
    if (opts?.requireAuthentication) boundKeys.add(k);
    else boundKeys.delete(k);
  },
  deleteItemAsync: async (k: string) => {
    secureStore.delete(k);
    boundKeys.delete(k);
  },
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => {
      await new Promise((r) => setTimeout(r, 2));
      return asyncStore.get(k) ?? null;
    },
    setItem: async (k: string, v: string) => {
      await new Promise((r) => setTimeout(r, 2));
      asyncStore.set(k, v);
    },
    removeItem: async (k: string) => {
      asyncStore.delete(k);
    },
  },
}));
vi.mock("expo-local-authentication", () => ({
  hasHardwareAsync: async () => true,
  isEnrolledAsync: async () => true,
  authenticateAsync: async () => ({ success: true }),
}));

import { saveAppLockEnabled } from "./appLock";
import {
  getAppId,
  getHandledNotificationId,
  loadUiState,
  migrateSessionStorageLock,
  saveUiState,
  secureSessionStorage,
  setHandledNotificationId,
} from "./storage";

describe("secureSessionStorage (native branch)", () => {
  beforeEach(() => {
    secureStore.clear();
    asyncStore.clear();
    boundKeys.clear();
    mockConstants.executionEnvironment = "bare";
    secureOpts.set = undefined;
    secureOpts.get = undefined;
  });

  it("binds reads/writes to OS auth when the app-lock pref is on", async () => {
    await saveAppLockEnabled(true);
    await secureSessionStorage.save({ token: "abc", expiresAt: 1234 });
    expect(secureOpts.set).toMatchObject({ requireAuthentication: true });
    expect(await secureSessionStorage.load()).toEqual({ token: "abc", expiresAt: 1234 });
    expect(secureOpts.get).toMatchObject({ requireAuthentication: true });
  });

  it("migrateSessionStorageLock re-stores bound then plain", async () => {
    await migrateSessionStorageLock(true, { token: "m", expiresAt: 9999 });
    expect(secureOpts.set).toMatchObject({ requireAuthentication: true });
    expect(secureStore.get("stridebot-session")).toContain('"token":"m"');
    await migrateSessionStorageLock(false, { token: "m", expiresAt: 9999 });
    expect(secureOpts.set).toBeUndefined();
  });

  it("Expo Go: deletes a previously bound item instead of plain-reading it", async () => {
    // Item stored bound (lock was enabled in an earlier Expo Go session).
    await secureSessionStorage.save({ token: "bound", expiresAt: 9999 });
    // (save above was plain; re-store bound directly to simulate):
    await migrateSessionStorageLock(true, { token: "bound", expiresAt: 9999 });
    expect(boundKeys.has("stridebot-session")).toBe(true);
    asyncStore.set("stridebot.appLock.enabled", "1");
    mockConstants.executionEnvironment = "storeClient";

    // Plain read would throw (ACL) and crash-loop Expo Go; load must
    // delete the bound item and report no session (sign-in screen).
    expect(await secureSessionStorage.load()).toBeNull();
    expect(secureStore.has("stridebot-session")).toBe(false);
  });

  it("Expo Go: plain items still load normally", async () => {
    await secureSessionStorage.save({ token: "plain", expiresAt: 9999 });
    mockConstants.executionEnvironment = "storeClient";
    expect(await secureSessionStorage.load()).toEqual({ token: "plain", expiresAt: 9999 });
  });

  it("round-trips a grant through SecureStore", async () => {
    await secureSessionStorage.save({ token: "abc", expiresAt: 1234 });
    expect(await secureSessionStorage.load()).toEqual({ token: "abc", expiresAt: 1234 });
    await secureSessionStorage.clear();
    expect(await secureSessionStorage.load()).toBeNull();
  });

  it("rejects malformed stored values", async () => {
    secureStore.set("stridebot-session", JSON.stringify({ token: 42, expiresAt: "x" }));
    expect(await secureSessionStorage.load()).toBeNull();
    secureStore.set("stridebot-session", "not json");
    expect(await secureSessionStorage.load()).toBeNull();
  });
});

describe("saveUiState serialization", () => {
  beforeEach(() => {
    asyncStore.clear();
  });

  it("concurrent patches never clobber each other", async () => {
    await Promise.all([
      saveUiState({ chatDraft: "first" }),
      saveUiState({ mode: "app" }),
      saveUiState({ chatDraft: "second" }),
      saveUiState({ appScreen: "portfolio" }),
    ]);
    const state = await loadUiState();
    expect(state.mode).toBe("app");
    expect(state.chatDraft).toBe("second");
    expect(state.appScreen).toBe("portfolio");
  });

  it("getAppId is stable across calls", async () => {
    const a = await getAppId();
    const b = await getAppId();
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("concurrent first getAppId calls mint ONE uuid (single-flight)", async () => {
    const before = cryptoCounter.n;
    const [a, b, c] = await Promise.all([getAppId(), getAppId(), getAppId()]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(cryptoCounter.n).toBe(before + 1); // exactly one mint
    expect(asyncStore.get("stridebot-app-id")).toBe(a);
  });

  it("a corrupted non-UUID stored app id is regenerated, not wedged forever", async () => {
    asyncStore.set("stridebot-app-id", "not-a-uuid");
    const id = await getAppId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(asyncStore.get("stridebot-app-id")).toBe(id);
    expect(await getAppId()).toBe(id); // and stable from now on
  });

  it("handled-notification id round-trips and defaults to null", async () => {
    expect(await getHandledNotificationId()).toBeNull();
    await setHandledNotificationId("notif-42");
    expect(await getHandledNotificationId()).toBe("notif-42");
    expect(asyncStore.get("stridebot-handled-notification")).toBe("notif-42");
  });

  it("loadUiState rejects non-object payloads instead of poisoning merges", async () => {
    asyncStore.set("stridebot-ui-state", JSON.stringify([1, 2, 3]));
    expect(await loadUiState()).toEqual({});
    asyncStore.set("stridebot-ui-state", JSON.stringify("oops"));
    expect(await loadUiState()).toEqual({});
    await saveUiState({ mode: "app" });
    expect(await loadUiState()).toEqual({ mode: "app" });
  });
});
