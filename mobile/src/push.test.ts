import { beforeEach, describe, expect, it, vi } from "vitest";

const apiCalls: { path: string; init?: { method?: string; body?: string } }[] = [];
type ListenerCb = (arg: never) => void;
const listeners = {
  response: [] as ListenerCb[],
  received: [] as ListenerCb[],
  subs: [] as { remove: ReturnType<typeof vi.fn> }[],
};
function recordSub(cb: ListenerCb, bucket: ListenerCb[]) {
  bucket.push(cb);
  const sub = { remove: vi.fn() };
  listeners.subs.push(sub);
  return sub;
}
const notif = {
  getPermissionsAsync: vi.fn(async () => ({ status: "granted" })),
  requestPermissionsAsync: vi.fn(async () => ({ status: "granted" })),
  setNotificationChannelAsync: vi.fn(async () => null),
  getExpoPushTokenAsync: vi.fn(async () => ({ data: "ExponentPushToken[test-token]" })),
  setNotificationHandler: vi.fn(),
  setBadgeCountAsync: vi.fn(async () => {}),
  addNotificationResponseReceivedListener: vi.fn((cb: ListenerCb) => recordSub(cb, listeners.response)),
  addNotificationReceivedListener: vi.fn((cb: ListenerCb) => recordSub(cb, listeners.received)),
  getLastNotificationResponseAsync: vi.fn(async () => null),
  AndroidImportance: { DEFAULT: 3, HIGH: 4 },
};

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-notifications", () => notif);
vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: { eas: { projectId: "test-project-id" } } } },
}));
vi.mock("./api", () => ({
  api: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    apiCalls.push({ path, init });
    return { ok: true };
  }),
}));
const handledIds = { current: null as string | null };
vi.mock("./storage", () => ({
  getAppId: vi.fn(async () => "123e4567-e89b-12d3-a456-426614174000"),
  getHandledNotificationId: vi.fn(async () => handledIds.current),
  setHandledNotificationId: vi.fn(async (id: string) => {
    handledIds.current = id;
  }),
}));

import { Platform } from "react-native";
import {
  buildRegisterBody,
  currentPushToken,
  getPushRegistrationState,
  initPushListeners,
  registerDevicePush,
  syncPushBadge,
  unregisterCurrentPush,
} from "./push";

beforeEach(() => {
  apiCalls.length = 0;
  handledIds.current = null;
  listeners.response.length = 0;
  listeners.received.length = 0;
  listeners.subs.length = 0;
  vi.clearAllMocks();
  (Platform as unknown as { OS: string }).OS = "ios";
  // clearAllMocks wiped implementations set via vi.fn(impl)? No — clear
  // keeps implementations; but mockReset-like behavior is not applied.
  notif.getPermissionsAsync.mockResolvedValue({ status: "granted" });
  notif.requestPermissionsAsync.mockResolvedValue({ status: "granted" });
  notif.getExpoPushTokenAsync.mockResolvedValue({ data: "ExponentPushToken[test-token]" });
  notif.getLastNotificationResponseAsync.mockResolvedValue(null);
});

describe("buildRegisterBody", () => {
  it("shapes the register payload", () => {
    expect(buildRegisterBody("tok", "ios", "app-1")).toEqual({
      token: "tok",
      platform: "ios",
      app_id: "app-1",
    });
  });
});

describe("registerDevicePush", () => {
  it("registers the Expo token with the backend on the happy path", async () => {
    const token = await registerDevicePush();
    expect(token).toBe("ExponentPushToken[test-token]");
    expect(currentPushToken()).toBe(token);
    expect(notif.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: "test-project-id" });
    expect(apiCalls).toHaveLength(1);
    expect(apiCalls[0].path).toBe("/api/miniapp/push/register");
    expect(JSON.parse(apiCalls[0].init?.body ?? "{}")).toEqual({
      token: "ExponentPushToken[test-token]",
      platform: "ios",
      app_id: "123e4567-e89b-12d3-a456-426614174000",
    });
  });

  it("requests permission once when undetermined, then proceeds", async () => {
    notif.getPermissionsAsync.mockResolvedValue({ status: "undetermined" });
    const token = await registerDevicePush();
    expect(notif.requestPermissionsAsync).toHaveBeenCalled();
    expect(token).toBe("ExponentPushToken[test-token]");
  });

  it("returns null without registering when permission is denied", async () => {
    notif.getPermissionsAsync.mockResolvedValue({ status: "denied" });
    notif.requestPermissionsAsync.mockResolvedValue({ status: "denied" });
    expect(await registerDevicePush()).toBeNull();
    expect(notif.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(apiCalls).toHaveLength(0);
  });

  it("swallows token-mint failures (Expo Go without project, emulator)", async () => {
    notif.getExpoPushTokenAsync.mockRejectedValue(new Error("no projectId"));
    await expect(registerDevicePush()).resolves.toBeNull();
    expect(apiCalls).toHaveLength(0);
  });

  it("is a no-op on web", async () => {
    (Platform as unknown as { OS: string }).OS = "web";
    expect(await registerDevicePush()).toBeNull();
    expect(notif.getPermissionsAsync).not.toHaveBeenCalled();
    expect(apiCalls).toHaveLength(0);
  });

  it("creates the Android notification channel and reports platform=android", async () => {
    (Platform as unknown as { OS: string }).OS = "android";
    const token = await registerDevicePush();
    expect(token).toBe("ExponentPushToken[test-token]");
    // HIGH-importance alerts channel by default; legacy default kept.
    expect(notif.setNotificationChannelAsync).toHaveBeenCalledWith(
      "alerts",
      expect.objectContaining({ importance: 4 }),
    );
    expect(notif.setNotificationChannelAsync).toHaveBeenCalledWith(
      "default",
      expect.objectContaining({ name: "StrideBot" }),
    );
    expect(JSON.parse(apiCalls[0].init?.body ?? "{}").platform).toBe("android");
  });

  it("records the registration state for Settings diagnostics", async () => {
    await registerDevicePush();
    expect(getPushRegistrationState()).toEqual({
      permissionStatus: "granted",
      token: "ExponentPushToken[test-token]",
      error: null,
    });
  });

  it("records the native failure reason instead of swallowing it", async () => {
    await unregisterCurrentPush(); // clear any token from earlier tests
    notif.getExpoPushTokenAsync.mockRejectedValue(
      new Error("Unable to get Firebase Messaging instance. Did you configure googleServicesFile path in app config?"),
    );
    await registerDevicePush();
    const state = getPushRegistrationState();
    expect(state.token).toBeNull();
    expect(state.permissionStatus).toBe("granted");
    expect(state.error).toContain("googleServicesFile");
  });

  it("records denied permission in the diagnostics state", async () => {
    await unregisterCurrentPush(); // clear any token from earlier tests
    notif.getPermissionsAsync.mockResolvedValue({ status: "denied" });
    notif.requestPermissionsAsync.mockResolvedValue({ status: "denied" });
    await registerDevicePush();
    const state = getPushRegistrationState();
    expect(state.permissionStatus).toBe("denied");
    expect(state.token).toBeNull();
    expect(state.error).toContain("permission is not granted");
  });

  it("does not touch Android channels on iOS", async () => {
    await registerDevicePush();
    expect(notif.setNotificationChannelAsync).not.toHaveBeenCalled();
  });

  it("returns null when permission stays denied after the prompt", async () => {
    notif.getPermissionsAsync.mockResolvedValue({ status: "undetermined" });
    notif.requestPermissionsAsync.mockResolvedValue({ status: "denied" });
    expect(await registerDevicePush()).toBeNull();
    expect(apiCalls).toHaveLength(0);
  });

  it("returns null on an empty token and on permission-check failure", async () => {
    notif.getExpoPushTokenAsync.mockResolvedValue({ data: "" });
    expect(await registerDevicePush()).toBeNull();
    expect(apiCalls).toHaveLength(0);

    notif.getExpoPushTokenAsync.mockResolvedValue({ data: "ExponentPushToken[test-token]" });
    notif.getPermissionsAsync.mockRejectedValue(new Error("native module missing"));
    expect(await registerDevicePush()).toBeNull();
    expect(apiCalls).toHaveLength(0);
  });
});

describe("unregisterCurrentPush", () => {
  it("posts the current token once and clears it", async () => {
    await registerDevicePush();
    apiCalls.length = 0;
    await unregisterCurrentPush();
    expect(currentPushToken()).toBeNull();
    expect(apiCalls).toHaveLength(1);
    expect(apiCalls[0].path).toBe("/api/miniapp/push/unregister");
    expect(JSON.parse(apiCalls[0].init?.body ?? "{}")).toEqual({ token: "ExponentPushToken[test-token]" });
    // Second call: nothing registered, no request.
    await unregisterCurrentPush();
    expect(apiCalls).toHaveLength(1);
  });
});

describe("syncPushBadge", () => {
  it("sets the native badge count, clamped at zero and floored", async () => {
    await syncPushBadge(7);
    expect(notif.setBadgeCountAsync).toHaveBeenCalledWith(7);
    await syncPushBadge(-3);
    expect(notif.setBadgeCountAsync).toHaveBeenCalledWith(0);
    await syncPushBadge(2.9);
    expect(notif.setBadgeCountAsync).toHaveBeenCalledWith(2);
  });

  it("is a no-op on web", async () => {
    (Platform as unknown as { OS: string }).OS = "web";
    await syncPushBadge(3);
    expect(notif.setBadgeCountAsync).not.toHaveBeenCalled();
  });
});

describe("initPushListeners", () => {
  it("delivers a cold-start tap exactly once and removes listeners", async () => {
    const tapped: unknown[] = [];
    notif.getLastNotificationResponseAsync.mockResolvedValue({
      notification: {
        request: {
          identifier: "cold-1",
          content: { data: { route: "stridebot://app/inbox" } },
        },
      },
    } as never);
    const cleanup = await initPushListeners({ onTap: (d) => tapped.push(d) });
    expect(tapped).toEqual([{ route: "stridebot://app/inbox" }]);
    // A second init (shell remount) must not re-deliver the same response.
    const cleanup2 = await initPushListeners({ onTap: (d) => tapped.push(d) });
    expect(tapped).toHaveLength(1);
    cleanup();
    cleanup2();
  });

  it("does not re-deliver a tap already handled in a previous launch", async () => {
    // Restart dedupe: the persisted identifier (from an earlier app
    // session) suppresses the replayed cold-start response even though
    // this launch's in-memory guard has never seen it.
    handledIds.current = "cold-1";
    const tapped: unknown[] = [];
    notif.getLastNotificationResponseAsync.mockResolvedValue({
      notification: {
        request: {
          identifier: "cold-1",
          content: { data: { route: "stridebot://app/inbox" } },
        },
      },
    } as never);
    const cleanup = await initPushListeners({ onTap: (d) => tapped.push(d) });
    expect(tapped).toHaveLength(0);
    cleanup();
  });

  it("persists the handled identifier when a cold-start tap fires", async () => {
    const tapped: unknown[] = [];
    notif.getLastNotificationResponseAsync.mockResolvedValue({
      notification: {
        request: {
          identifier: "cold-2",
          content: { data: { route: "stridebot://app/inbox" } },
        },
      },
    } as never);
    const cleanup = await initPushListeners({ onTap: (d) => tapped.push(d) });
    expect(tapped).toHaveLength(1);
    expect(handledIds.current).toBe("cold-2");
    cleanup();
  });

  it("routes warm taps and persists their identifier", async () => {
    const tapped: unknown[] = [];
    const cleanup = await initPushListeners({ onTap: (d) => tapped.push(d) });
    const cb = listeners.response[0] as unknown as (resp: unknown) => void;
    cb({
      notification: {
        request: {
          identifier: "warm-1",
          content: { data: { route: "stridebot://app/portfolio" } },
        },
      },
    });
    expect(tapped).toEqual([{ route: "stridebot://app/portfolio" }]);
    expect(handledIds.current).toBe("warm-1");
    cleanup();
  });

  it("fires onForeground for foregrounded notifications and cleanup removes subs", async () => {
    const onForeground = vi.fn();
    const cleanup = await initPushListeners({ onTap: vi.fn(), onForeground });
    expect(listeners.received).toHaveLength(1);
    (listeners.received[0] as unknown as (n: unknown) => void)({});
    expect(onForeground).toHaveBeenCalledTimes(1);
    expect(listeners.subs).toHaveLength(2);
    cleanup();
    for (const sub of listeners.subs) expect(sub.remove).toHaveBeenCalledTimes(1);
  });

  it("is a no-op with a harmless cleanup on web", async () => {
    (Platform as unknown as { OS: string }).OS = "web";
    const onTap = vi.fn();
    const cleanup = await initPushListeners({ onTap });
    cleanup();
    expect(onTap).not.toHaveBeenCalled();
    expect(notif.addNotificationResponseReceivedListener).not.toHaveBeenCalled();
  });
});
