// Web storage branch: localStorage-backed session persistence
// (the branch that fixed the SecureStore-web crash on device).

import { beforeEach, describe, expect, it, vi } from "vitest";

const backing = new Map<string, string>();

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-crypto", () => ({
  randomUUID: () => "00000000-0000-4000-8000-000000000001",
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => {
    throw new Error("SecureStore must not be touched on web");
  },
  setItemAsync: async () => {
    throw new Error("SecureStore must not be touched on web");
  },
  deleteItemAsync: async () => {
    throw new Error("SecureStore must not be touched on web");
  },
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => backing.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      backing.set(k, v);
    },
  },
}));

vi.stubGlobal("localStorage", {
  getItem: (k: string) => backing.get(k) ?? null,
  setItem: (k: string, v: string) => backing.set(k, v),
  removeItem: (k: string) => backing.delete(k),
});

import { secureSessionStorage } from "./storage";

describe("secureSessionStorage (web branch)", () => {
  beforeEach(() => backing.clear());

  it("round-trips via localStorage without touching SecureStore", async () => {
    await secureSessionStorage.save({ token: "web-tok", expiresAt: 9999 });
    expect(backing.get("stridebot-session")).toContain("web-tok");
    expect(await secureSessionStorage.load()).toEqual({ token: "web-tok", expiresAt: 9999 });
    await secureSessionStorage.clear();
    expect(await secureSessionStorage.load()).toBeNull();
  });
});
