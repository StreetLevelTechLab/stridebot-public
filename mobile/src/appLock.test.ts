// App lock preference + capability logic. react-native /
// async-storage / expo-local-authentication are fully mocked so this
// runs in node without loading RN's Flow sources (storage.test pattern).

import { beforeEach, describe, expect, it, vi } from "vitest";

const asyncStore = new Map<string, string>();

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => asyncStore.get(k) ?? null,
    setItem: async (k: string, v: string) => {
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

import {
  appLockAvailable,
  canEnableAppLock,
  loadAppLockEnabled,
  promptAppUnlock,
  saveAppLockEnabled,
} from "./appLock";

describe("app lock preference", () => {
  beforeEach(() => {
    asyncStore.clear();
  });

  it("defaults to disabled and round-trips enable/disable", async () => {
    expect(await loadAppLockEnabled()).toBe(false);
    await saveAppLockEnabled(true);
    expect(await loadAppLockEnabled()).toBe(true);
    await saveAppLockEnabled(false);
    expect(await loadAppLockEnabled()).toBe(false);
  });
});

describe("appLockAvailable (pure capability rule)", () => {
  it("requires native platform, hardware, and enrollment", () => {
    expect(appLockAvailable("ios", true, true)).toBe(true);
    expect(appLockAvailable("android", true, true)).toBe(true);
    expect(appLockAvailable("web", true, true)).toBe(false);
    expect(appLockAvailable("ios", false, true)).toBe(false);
    expect(appLockAvailable("ios", true, false)).toBe(false);
  });
});

describe("native-backed helpers (mocked OS APIs)", () => {
  it("canEnableAppLock reflects hardware + enrollment", async () => {
    expect(await canEnableAppLock()).toBe(true);
  });

  it("promptAppUnlock returns the OS result", async () => {
    expect(await promptAppUnlock()).toBe(true);
  });
});
