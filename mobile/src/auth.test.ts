// Auth state machines with the transport fully mocked: email OTP
// errors, Telegram link start/poll axes, session adoption. This is
// the logic Settings' Link-Telegram and AuthScreen flows ride on.

import { beforeEach, describe, expect, it, vi } from "vitest";

const { publicPost, apiFn, setGrant, clearSession, openURL, platformOS, appleAvailable, appleSignIn } = vi.hoisted(
  () => ({
    publicPost: vi.fn(),
    apiFn: vi.fn(),
    setGrant: vi.fn(async () => {}),
    clearSession: vi.fn(async () => {}),
    openURL: vi.fn(async () => {}),
    platformOS: { current: "ios" },
    appleAvailable: vi.fn(async () => true),
    appleSignIn: vi.fn(async (..._args: unknown[]) => ({ identityToken: "apple-jwt" })),
  }),
);

vi.mock("./api", () => ({ publicPost, api: apiFn }));
vi.mock("./session", () => ({ sessionManager: { setGrant, clear: clearSession } }));
vi.mock("./storage", () => ({ getAppId: async () => "11111111-2222-4333-8444-555555555555" }));
vi.mock("expo-linking", () => ({ openURL }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return platformOS.current;
    },
  },
}));
const nativeMods = vi.hoisted(() => ({ present: true, ownership: "standalone" as string | null }));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "ExpoAppleAuthentication" && nativeMods.present ? {} : null,
}));
vi.mock("expo-constants", () => ({
  default: {
    get appOwnership() {
      return nativeMods.ownership;
    },
  },
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  getRandomBytesAsync: async (n: number) => new Uint8Array(n).fill(0xab),
  digestStringAsync: async (_algo: string, value: string) => `sha256(${value})`,
}));
vi.mock("expo-apple-authentication", () => ({
  isAvailableAsync: appleAvailable,
  signInAsync: appleSignIn,
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));

import { ApiError } from "@stridebot/contract/api";
import {
  awaitAccountDeletion,
  awaitTelegramLink,
  awaitTelegramMerge,
  bytesToHex,
  deleteAccountWithEmail,
  deleteAccountWithSession,
  isAppleSignInAvailable,
  linkEmail,
  makeAppleNonce,
  pollAccountDeletion,
  pollTelegramLink,
  requestAccountDeletion,
  requestEmailOtp,
  signInWithApple,
  signOut,
  startTelegramLink,
  verifyEmailOtp,
} from "./auth";

const grantBody = { token: "tok-1", expires_at: 9999999999, user_id: 42 };

describe("email OTP", () => {
  beforeEach(() => {
    publicPost.mockReset();
    setGrant.mockClear();
  });

  it("requestEmailOtp maps 429/503/502 to friendly ApiErrors", async () => {
    publicPost.mockResolvedValueOnce({ status: 429, data: {} });
    await expect(requestEmailOtp("a@b.co")).rejects.toMatchObject({ status: 429 });
    publicPost.mockResolvedValueOnce({ status: 503, data: {} });
    await expect(requestEmailOtp("a@b.co")).rejects.toMatchObject({ status: 503 });
    publicPost.mockResolvedValueOnce({ status: 502, data: {} });
    await expect(requestEmailOtp("a@b.co")).rejects.toMatchObject({ status: 502 });
  });

  it("verifyEmailOtp adopts the session grant with the stable app id", async () => {
    publicPost.mockResolvedValueOnce({ status: 200, data: grantBody });
    const grant = await verifyEmailOtp("a@b.co", "123456");
    expect(grant.token).toBe("tok-1");
    expect(setGrant).toHaveBeenCalledWith(expect.objectContaining({ token: "tok-1" }));
    const [, body] = publicPost.mock.calls[0];
    expect(body).toMatchObject({ app_id: "11111111-2222-4333-8444-555555555555" });
  });

  it("verifyEmailOtp 401 stays a friendly invalid-code error and adopts nothing", async () => {
    publicPost.mockResolvedValueOnce({ status: 401, data: { error: "invalid" } });
    await expect(verifyEmailOtp("a@b.co", "000000")).rejects.toMatchObject({ status: 401 });
    expect(setGrant).not.toHaveBeenCalled();
  });
});

describe("signOut", () => {
  beforeEach(() => {
    apiFn.mockReset();
    clearSession.mockClear();
  });

  it("revokes the server session, then clears locally", async () => {
    apiFn.mockResolvedValueOnce({ ok: true });
    await signOut();
    expect(apiFn).toHaveBeenCalledWith("/api/miniapp/session/logout", { method: "POST", body: "{}" });
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it("still clears locally when the logout call fails (offline/expired)", async () => {
    apiFn.mockRejectedValueOnce(new TypeError("network down"));
    await signOut(); // must not throw
    expect(clearSession).toHaveBeenCalledTimes(1);
  });
});

describe("settings email link", () => {
  beforeEach(() => apiFn.mockReset());

  it("linked applies immediately", async () => {
    apiFn.mockResolvedValueOnce({ ok: true, status: "linked" });
    await expect(linkEmail("a@b.co", "123456")).resolves.toEqual({ status: "linked" });
    expect(apiFn).toHaveBeenCalledWith(
      "/api/miniapp/auth/email/link",
      { method: "POST", body: JSON.stringify({ email: "a@b.co", code: "123456" }) },
      { suppressUnauthorized: true },
    );
  });

  it("a session 401 (not OTP wording) is NOT relabeled as a bad code", async () => {
    apiFn.mockRejectedValueOnce(new ApiError(401, "session expired — sign in again"));
    await expect(linkEmail("a@b.co", "123456")).rejects.toMatchObject({
      status: 401,
      message: "session expired — sign in again",
    });
  });

  it("bad OTP (401 from older backends, 422 from newer) becomes a friendly 422, never a bounce", async () => {
    for (const status of [401, 422]) {
      apiFn.mockRejectedValueOnce(new ApiError(status, "invalid or expired code"));
      await expect(linkEmail("a@b.co", "000000")).rejects.toMatchObject({
        status: 422,
        message: "Invalid or expired code. Request a new code and try again.",
      });
      expect(apiFn).toHaveBeenLastCalledWith(
        "/api/miniapp/auth/email/link",
        { method: "POST", body: JSON.stringify({ email: "a@b.co", code: "000000" }) },
        { suppressUnauthorized: true },
      );
    }
  });

  it("telegram_confirmation_required is surfaced with its deep link (never claimed linked)", async () => {
    apiFn.mockResolvedValueOnce({
      ok: true,
      status: "telegram_confirmation_required",
      deep_link: "https://t.me/Bot?start=link_xyz",
    });
    await expect(linkEmail("a@b.co", "123456")).resolves.toEqual({
      status: "telegram_confirmation_required",
      deepLink: "https://t.me/Bot?start=link_xyz",
    });
  });

  it("409 merge_required propagates as ApiError for the merge guidance", async () => {
    apiFn.mockRejectedValueOnce(new ApiError(409, "merge_required"));
    await expect(linkEmail("a@b.co", "123456")).rejects.toMatchObject({ status: 409 });
  });
});

describe("telegram link", () => {
  beforeEach(() => {
    publicPost.mockReset();
    setGrant.mockClear();
    openURL.mockClear();
  });

  it("startTelegramLink opens the deep link and returns the code", async () => {
    publicPost.mockResolvedValueOnce({
      status: 200,
      data: { code: "code-1", deep_link: "https://t.me/Bot?start=link_code-1" },
    });
    await expect(startTelegramLink()).resolves.toBe("code-1");
    expect(openURL).toHaveBeenCalledWith("https://t.me/Bot?start=link_code-1");
  });

  it("startTelegramLink 429 is a friendly rate-limit error", async () => {
    publicPost.mockResolvedValueOnce({ status: 429, data: {} });
    await expect(startTelegramLink()).rejects.toMatchObject({ status: 429 });
    expect(openURL).not.toHaveBeenCalled();
  });

  it("poll: pending → linked adopts the grant exactly once", async () => {
    publicPost
      .mockResolvedValueOnce({ status: 200, data: { status: "pending" } })
      .mockResolvedValueOnce({ status: 200, data: { status: "linked", ...grantBody } });
    expect(await pollTelegramLink("code-1")).toEqual({ status: "pending" });
    const linked = await pollTelegramLink("code-1");
    expect(linked.status).toBe("linked");
    expect(setGrant).toHaveBeenCalledTimes(1);
  });

  it("poll: 409 merge_required is a state, not an exception", async () => {
    publicPost.mockResolvedValueOnce({ status: 409, data: { status: "merge_required" } });
    expect(await pollTelegramLink("code-1")).toEqual({ status: "merge_required" });
    expect(setGrant).not.toHaveBeenCalled();
  });

  it("poll: terminal states pass through; 401 throws", async () => {
    publicPost.mockResolvedValueOnce({ status: 200, data: { status: "expired" } });
    expect(await pollTelegramLink("code-1")).toEqual({ status: "expired" });
    publicPost.mockResolvedValueOnce({ status: 200, data: { status: "redeemed" } });
    expect(await pollTelegramLink("code-1")).toEqual({ status: "redeemed" });
    publicPost.mockResolvedValueOnce({ status: 401, data: {} });
    await expect(pollTelegramLink("code-1")).rejects.toMatchObject({ status: 401 });
  });

  it("awaitTelegramLink stops at the first terminal state", async () => {
    publicPost
      .mockResolvedValueOnce({ status: 200, data: { status: "pending" } })
      .mockResolvedValueOnce({ status: 200, data: { status: "cancelled" } });
    const ticks: string[] = [];
    const result = await awaitTelegramLink("code-1", {
      attempts: 10,
      intervalMs: 1,
      onTick: (p) => ticks.push(p.status),
    });
    expect(result.status).toBe("cancelled");
    expect(ticks).toEqual(["pending", "cancelled"]);
    expect(publicPost).toHaveBeenCalledTimes(2);
  });

  it("awaitTelegramLink exhausts attempts still pending", async () => {
    publicPost.mockResolvedValue({ status: 200, data: { status: "pending" } });
    const result = await awaitTelegramLink("code-1", { attempts: 3, intervalMs: 1 });
    expect(result.status).toBe("pending");
    expect(publicPost).toHaveBeenCalledTimes(3);
  });

  it("awaitTelegramLink rides out a transient network failure mid-poll", async () => {
    publicPost
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce({ status: 200, data: { status: "pending" } })
      .mockResolvedValueOnce({ status: 200, data: { status: "linked", ...grantBody } });
    const result = await awaitTelegramLink("code-1", { attempts: 5, intervalMs: 1 });
    expect(result.status).toBe("linked");
    expect(setGrant).toHaveBeenCalledTimes(1);
  });

  it("awaitTelegramLink still fails fast on 401 (bad code)", async () => {
    publicPost.mockResolvedValue({ status: 401, data: {} });
    await expect(awaitTelegramLink("code-1", { attempts: 5, intervalMs: 1 })).rejects.toMatchObject({ status: 401 });
    expect(publicPost).toHaveBeenCalledTimes(1);
  });

  it("awaitTelegramLink throws the last error when no poll ever got a response", async () => {
    publicPost.mockRejectedValue(new TypeError("network down"));
    await expect(awaitTelegramLink("code-1", { attempts: 3, intervalMs: 1 })).rejects.toThrow("network down");
    expect(publicPost).toHaveBeenCalledTimes(3);
  });
});

describe("telegram merge polling", () => {
  beforeEach(() => {
    publicPost.mockReset();
    setGrant.mockClear();
  });

  it("merged adopts the survivor grant; 429 reads as pending", async () => {
    publicPost
      .mockResolvedValueOnce({ status: 429, data: {} })
      .mockResolvedValueOnce({ status: 200, data: { status: "merged", ...grantBody } });
    const result = await awaitTelegramMerge("mcode", { attempts: 5, intervalMs: 1 });
    expect(result.status).toBe("merged");
    expect(setGrant).toHaveBeenCalledTimes(1);
    expect(publicPost).toHaveBeenCalledTimes(2);
  });

  it("terminal merge states pass through without adopting", async () => {
    publicPost.mockResolvedValueOnce({ status: 200, data: { status: "failed" } });
    const result = await awaitTelegramMerge("mcode", { attempts: 5, intervalMs: 1 });
    expect(result).toEqual({ status: "failed" });
    expect(setGrant).not.toHaveBeenCalled();
  });

  it("rides out transient failures, then exhausts still pending", async () => {
    publicPost
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValue({ status: 200, data: { status: "pending" } });
    const result = await awaitTelegramMerge("mcode", { attempts: 3, intervalMs: 1 });
    expect(result.status).toBe("pending");
  });
});

describe("Sign in with Apple (Phase 8)", () => {
  beforeEach(() => {
    publicPost.mockReset();
    setGrant.mockClear();
    appleAvailable.mockReset();
    appleSignIn.mockReset();
    platformOS.current = "ios";
    nativeMods.present = true;
    nativeMods.ownership = "standalone";
    appleAvailable.mockResolvedValue(true);
    appleSignIn.mockResolvedValue({ identityToken: "apple-jwt" });
  });

  it("bytesToHex encodes zero-padded lowercase hex", () => {
    expect(bytesToHex(new Uint8Array([0, 15, 255, 171]))).toBe("000fffab");
    expect(bytesToHex(new Uint8Array([]))).toBe("");
  });

  it("makeAppleNonce returns a 32-byte raw hex and its sha256 digest", async () => {
    const { raw, hashed } = await makeAppleNonce();
    expect(raw).toMatch(/^[0-9a-f]{64}$/);
    expect(hashed).toBe(`sha256(${raw})`); // mocked digest echoes its input
  });

  it("availability is iOS-only and fail-soft", async () => {
    expect(await isAppleSignInAvailable()).toBe(true);
    platformOS.current = "android";
    expect(await isAppleSignInAvailable()).toBe(false);
    platformOS.current = "ios";
    appleAvailable.mockRejectedValueOnce(new Error("no native module"));
    expect(await isAppleSignInAvailable()).toBe(false);
  });

  it("never imports the Apple JS when the native module is absent (Expo Go crash guard)", async () => {
    nativeMods.present = false;
    expect(await isAppleSignInAvailable()).toBe(false);
    expect(appleAvailable).not.toHaveBeenCalled();
    await expect(signInWithApple()).rejects.toMatchObject({ status: 401 });
    expect(appleSignIn).not.toHaveBeenCalled();
  });

  it("never imports the Apple JS inside Expo Go even when the native module exists", async () => {
    // The observed on-device crash: Expo Go's binary carries the module,
    // but loading the package JS at startup kills the app. Ownership
    // 'expo' must short-circuit before any import.
    nativeMods.ownership = "expo";
    expect(await isAppleSignInAvailable()).toBe(false);
    expect(appleAvailable).not.toHaveBeenCalled();
  });

  it("signs in: hashed nonce to Apple, RAW nonce to the backend (it hashes for comparison)", async () => {
    publicPost.mockResolvedValueOnce({ status: 200, data: grantBody });
    const grant = await signInWithApple();
    expect(grant.token).toBe("tok-1");
    const signInArg = appleSignIn.mock.calls[0]?.[0] as { nonce: string; requestedScopes: number[] };
    // Mocked crypto: raw = 32 bytes of 0xab as hex; digest echoes input.
    const expectedRaw = "ab".repeat(32);
    expect(signInArg.nonce).toBe(`sha256(${expectedRaw})`);
    expect(signInArg.requestedScopes).toEqual([0, 1]);
    const [path, body] = publicPost.mock.calls[0];
    expect(path).toBe("/api/miniapp/auth/social");
    expect(body).toMatchObject({
      provider: "apple",
      id_token: "apple-jwt",
      app_id: "11111111-2222-4333-8444-555555555555",
      nonce: expectedRaw,
    });
  });

  it("missing identity token fails before any backend call", async () => {
    appleSignIn.mockResolvedValueOnce({ identityToken: undefined } as never);
    await expect(signInWithApple()).rejects.toMatchObject({ status: 401 });
    expect(publicPost).not.toHaveBeenCalled();
    expect(setGrant).not.toHaveBeenCalled();
  });

  it("409 merge_required surfaces as a merge-routed ApiError and adopts nothing", async () => {
    publicPost.mockResolvedValueOnce({ status: 409, data: { error: "merge_required" } });
    await expect(signInWithApple()).rejects.toMatchObject({ status: 409 });
    expect(setGrant).not.toHaveBeenCalled();
  });
});

describe("account deletion helpers (Phase 8)", () => {
  beforeEach(() => {
    publicPost.mockReset();
    apiFn.mockReset();
  });

  it("requestAccountDeletion maps all three backend modes", async () => {
    apiFn.mockResolvedValueOnce({ mode: "telegram", code: "c1", deep_link: "https://t.me/x", expires_in: 600 });
    expect(await requestAccountDeletion()).toEqual({
      mode: "telegram",
      code: "c1",
      deep_link: "https://t.me/x",
      expires_in: 600,
    });
    apiFn.mockResolvedValueOnce({ mode: "email", email: "a@b.co" });
    expect(await requestAccountDeletion()).toEqual({ mode: "email", email: "a@b.co" });
    apiFn.mockResolvedValueOnce({ mode: "session" });
    expect(await requestAccountDeletion()).toEqual({ mode: "session", providers: [] });
    // F7: linked social providers ride along for the re-auth step.
    apiFn.mockResolvedValueOnce({ mode: "session", providers: ["apple"] });
    expect(await requestAccountDeletion()).toEqual({ mode: "session", providers: ["apple"] });
    apiFn.mockResolvedValueOnce({ mode: "mystery" });
    await expect(requestAccountDeletion()).rejects.toThrow("Couldn't start");
  });

  it("pollAccountDeletion maps states, 429→pending, 401→ApiError", async () => {
    publicPost.mockResolvedValueOnce({ status: 200, data: { status: "deleted" } });
    expect(await pollAccountDeletion("c")).toEqual({ status: "deleted" });
    publicPost.mockResolvedValueOnce({ status: 429, data: {} });
    expect(await pollAccountDeletion("c")).toEqual({ status: "pending" });
    publicPost.mockResolvedValueOnce({ status: 200, data: { status: "weird" } });
    expect(await pollAccountDeletion("c")).toEqual({ status: "pending" });
    publicPost.mockResolvedValueOnce({ status: 401, data: {} });
    await expect(pollAccountDeletion("c")).rejects.toMatchObject({ status: 401 });
  });

  it("awaitAccountDeletion polls pending→deleted and fails fast on 401", async () => {
    publicPost
      .mockResolvedValueOnce({ status: 200, data: { status: "pending" } })
      .mockResolvedValueOnce({ status: 200, data: { status: "deleted" } });
    expect(await awaitAccountDeletion("c", { attempts: 5, intervalMs: 1 })).toEqual({ status: "deleted" });
    publicPost.mockResolvedValueOnce({ status: 401, data: {} });
    await expect(awaitAccountDeletion("c", { attempts: 5, intervalMs: 1 })).rejects.toMatchObject({
      status: 401,
    });
  });

  it("delete executors always send confirm:true to the right routes", async () => {
    apiFn.mockResolvedValue({ ok: true });
    await deleteAccountWithEmail("123456");
    expect(apiFn).toHaveBeenCalledWith(
      "/api/miniapp/account/delete/email",
      { method: "POST", body: JSON.stringify({ code: "123456", confirm: true }) },
      { suppressUnauthorized: true },
    );
    await deleteAccountWithSession();
    expect(apiFn).toHaveBeenCalledWith("/api/miniapp/account/delete", {
      method: "POST",
      body: JSON.stringify({ confirm: true }),
    });
    // F7: a fresh social proof travels alongside the confirm.
    await deleteAccountWithSession({ provider: "apple", id_token: "tok", nonce: "n1" });
    expect(apiFn).toHaveBeenCalledWith("/api/miniapp/account/delete", {
      method: "POST",
      body: JSON.stringify({ confirm: true, provider: "apple", id_token: "tok", nonce: "n1" }),
    });
  });
});
