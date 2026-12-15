import { ApiError } from "@stridebot/contract/api";
import type { SessionGrant } from "@stridebot/contract/session";
import * as Crypto from "expo-crypto";
import * as Linking from "expo-linking";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";
import { api, publicPost } from "./api";
import { sessionManager } from "./session";
import { getAppId } from "./storage";

interface SessionPayload {
  ok?: boolean;
  token?: string;
  expires_at?: number;
  user_id?: number;
  error?: string;
  message?: string;
}

async function adoptSession(payload: SessionPayload, status: number): Promise<SessionGrant> {
  if (status < 200 || status >= 300 || !payload.token) {
    throw new ApiError(status || 401, payload.error || payload.message || "sign-in failed");
  }
  const grant: SessionGrant = {
    token: payload.token,
    expiresAt: payload.expires_at ?? Date.now() / 1000 + 3600,
  };
  await sessionManager.setGrant(grant);
  return grant;
}

export async function signOut(): Promise<void> {
  // Revoke the server-side session too (best-effort): clearing only
  // the local grant would leave a valid ~1h bearer token behind.
  // Local clear happens regardless of the network outcome.
  try {
    await api("/api/miniapp/session/logout", { method: "POST", body: "{}" });
  } catch {
    /* offline/expired already — local sign-out still proceeds */
  }
  await sessionManager.clear();
}

// ── Settings email link (Phase 3) ─────────────────────────────────────────────

export type EmailLinkResult =
  | { status: "linked" }
  | { status: "telegram_confirmation_required"; deepLink: string };

/**
 * Link an email to the signed-in canonical. On a Telegram-borne
 * account an email *change* does not apply immediately: the backend
 * parks it behind an `email_change` code that must be confirmed from
 * the same Telegram account (spec §3.6). Callers must surface that —
 * claiming "linked" for the parked state would be wrong.
 */
/**
 * OTP-proof failure vs session failure on authenticated routes:
 * newer backends answer 422 for OTP-invalid; older ones answered
 * 401 with the same "invalid or expired code" message. A 401 with
 * any other message is a session failure and must not be
 * relabeled as a bad code (the session watcher bounces it).
 */
export function isOtpInvalidError(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    (e.status === 422 || (e.status === 401 && /invalid or expired code/i.test(e.message)))
  );
}

export async function linkEmail(email: string, code: string): Promise<EmailLinkResult> {
  let data: { status?: string; deep_link?: string };
  try {
    // suppressUnauthorized: a bad/expired OTP is a domain error here,
    // never a session failure — older backends answer it with 401
    // (newer ones 422) and the client must not bounce to sign-in.
    data = await api<{ status?: string; deep_link?: string }>(
      "/api/miniapp/auth/email/link",
      { method: "POST", body: JSON.stringify({ email, code }) },
      { suppressUnauthorized: true },
    );
  } catch (e) {
    if (isOtpInvalidError(e)) {
      throw new ApiError(422, "Invalid or expired code. Request a new code and try again.");
    }
    throw e;
  }
  if (data.status === "telegram_confirmation_required") {
    return { status: "telegram_confirmation_required", deepLink: data.deep_link ?? "" };
  }
  return { status: "linked" };
}

// ── Email OTP sign-in (Phase 2) ───────────────────────────────────────────────

export async function requestEmailOtp(email: string): Promise<void> {
  const { status, data } = await publicPost<SessionPayload>("/api/miniapp/auth/email/request", { email });
  if (status === 429) throw new ApiError(429, "Too many code requests — wait a minute and retry.");
  if (status === 503) throw new ApiError(503, "Email sign-in isn't available right now.");
  // 502 = the mail provider rejected the send (server-side config),
  // not a user typo — don't blame the address the user typed.
  if (status === 502) throw new ApiError(502, "Couldn't send the sign-in email right now — try again in a moment.");
  if (status < 200 || status >= 300) throw new ApiError(status, data.error || "invalid email");
}

export async function verifyEmailOtp(email: string, code: string): Promise<SessionGrant> {
  const appId = await getAppId();
  const { status, data } = await publicPost<SessionPayload>("/api/miniapp/auth/email/verify", {
    email,
    code,
    app_id: appId,
  });
  if (status === 401) throw new ApiError(401, "Invalid or expired code.");
  return adoptSession(data, status);
}

// ── Sign in with Apple (Phase 8) ──────────────────────────────────────────────

/** Hex-encode random bytes (nonce material; pure, unit tested). */
export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * One-time nonce pair for social sign-in. Apple echoes the request
 * nonce verbatim into the id_token's ``nonce`` claim, so the SHA-256
 * hex digest goes to Apple; our backend expects the RAW nonce and
 * hashes it for comparison (spec §3.5, app_auth.py social_sign_in).
 */
export async function makeAppleNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = bytesToHex(await Crypto.getRandomBytesAsync(32));
  const hashed = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, raw);
  return { raw, hashed };
}

/**
 * Native-presence probe that does NOT load the expo-apple-authentication
 * JS: its module registers a native view component at import time, which
 * hard-crashes Expo Go builds lacking the native side (observed on
 * device: black screen → app crash on AuthScreen mount). Returns false
 * without importing anything when the binary has no Apple module.
 */
export function appleNativeModulePresent(): boolean {
  try {
    return Boolean(requireOptionalNativeModule("ExpoAppleAuthentication"));
  } catch {
    return false;
  }
}

/**
 * True on iOS devices where Sign in with Apple can actually run.
 * Expo Go is excluded outright: even where its binary carries the
 * native module, the package JS crashes the app on load there
 * (observed on device — import-time native view registration), and
 * real Apple sign-in needs a dev build's entitlement anyway.
 */
export async function isAppleSignInAvailable(): Promise<boolean> {
  if (Platform.OS !== "ios" || !appleNativeModulePresent()) return false;
  try {
    const Constants = (await import("expo-constants")).default;
    if (Constants?.appOwnership === "expo") return false;
  } catch {
    // Constants unavailable: fall through to the import attempt below.
  }
  try {
    const Apple = await import("expo-apple-authentication");
    return await Apple.isAvailableAsync();
  } catch {
    return false;
  }
}

/**
 * Native Sign in with Apple → backend social verification (RS256/JWKS,
 * Phase 2) → session grant. Throws ApiError(409) when the Apple account
 * belongs to a different canonical (merge required, spec §4.2) so the
 * caller can route the user through the email merge proof.
 */
/**
 * Mint a FRESH Apple identity token (+ its raw nonce) without
 * contacting the backend — the step-up proof for session-mode
 * account deletion (assessment F7), where the token must be
 * presented to a different endpoint than sign-in.
 */
export async function getFreshAppleIdentityToken(): Promise<{ id_token: string; nonce: string }> {
  if (!appleNativeModulePresent()) {
    throw new ApiError(401, "Sign in with Apple isn't available in this build.");
  }
  const Apple = await import("expo-apple-authentication");
  const { raw, hashed } = await makeAppleNonce();
  // Apple echoes the request nonce VERBATIM into the token's nonce
  // claim, so the hashed value goes to Apple; the backend expects the
  // RAW nonce and hashes it for comparison (spec §3.5, app_auth.py).
  const credential = await Apple.signInAsync({
    requestedScopes: [Apple.AppleAuthenticationScope.FULL_NAME, Apple.AppleAuthenticationScope.EMAIL],
    nonce: hashed,
  });
  if (!credential.identityToken) {
    throw new ApiError(401, "Apple sign-in didn't return a token. Try again.");
  }
  return { id_token: credential.identityToken, nonce: raw };
}

export async function signInWithApple(): Promise<SessionGrant> {
  const { id_token, nonce } = await getFreshAppleIdentityToken();
  const appId = await getAppId();
  const { status, data } = await publicPost<SessionPayload>("/api/miniapp/auth/social", {
    provider: "apple",
    id_token,
    app_id: appId,
    nonce,
  });
  if (status === 409) {
    throw new ApiError(
      409,
      "This Apple account belongs to a different StrideBot account. Sign in with email, then merge from Settings.",
    );
  }
  return adoptSession(data, status);
}

// ── Continue with Telegram (Phase 3) ──────────────────────────────────────────

/** Mint a telegram_link code and open the bot deep link. Returns the code. */
export async function startTelegramLink(): Promise<string> {
  const appId = await getAppId();
  const { status, data } = await publicPost<{ code?: string; deep_link?: string; error?: string }>(
    "/api/miniapp/auth/link/telegram/request",
    { app_id: appId },
  );
  if (status === 429) throw new ApiError(429, "Too many link requests — wait a moment.");
  if (status < 200 || status >= 300 || !data.code || !data.deep_link) {
    throw new ApiError(status, data.error || "could not start Telegram linking");
  }
  await Linking.openURL(data.deep_link);
  return data.code;
}

export type TelegramLinkPoll =
  | { status: "pending" | "expired" | "cancelled" | "redeemed" }
  | { status: "linked"; grant: SessionGrant }
  | { status: "merge_required" };

export async function pollTelegramLink(code: string): Promise<TelegramLinkPoll> {
  const appId = await getAppId();
  const { status, data } = await publicPost<SessionPayload & { status?: string }>(
    "/api/miniapp/auth/link/telegram/status",
    { app_id: appId, code },
  );
  if (status === 401) throw new ApiError(401, "Invalid link code.");
  if (status === 409 || data.status === "merge_required") return { status: "merge_required" };
  if (status >= 200 && status < 300 && data.status === "linked" && data.token) {
    return { status: "linked", grant: await adoptSession(data, status) };
  }
  const s = data.status;
  return { status: s === "expired" || s === "cancelled" || s === "redeemed" ? s : "pending" };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Poll until terminal or attempts run out (sign-in screen helper).
 * Transient transport failures (a dropped packet mid-poll) count as
 * an attempt and retry — aborting the whole link flow on the first
 * network hiccup would strand a confirmation the user already made
 * in Telegram. A hard error (401 bad code) still fails immediately,
 * and if *no* poll ever got a response the last error is thrown. */
export async function awaitTelegramLink(
  code: string,
  opts: { attempts?: number; intervalMs?: number; onTick?: (p: TelegramLinkPoll) => void } = {},
): Promise<TelegramLinkPoll> {
  const attempts = opts.attempts ?? 40;
  const intervalMs = opts.intervalMs ?? 3000;
  let last: TelegramLinkPoll = { status: "pending" };
  let gotResponse = false;
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      last = await pollTelegramLink(code);
      gotResponse = true;
      opts.onTick?.(last);
      if (last.status !== "pending") return last;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) throw e; // bad code — retrying can't help
      lastError = e;
    }
    if (i < attempts - 1) await sleep(intervalMs);
  }
  if (!gotResponse && lastError) throw lastError;
  return last;
}

// ── Merge via Telegram (Phase 4) ──────────────────────────────────────────────

export type TelegramMergePoll =
  | { status: "pending" }
  | { status: "merged"; grant: SessionGrant }
  | { status: "redeemed" | "cancelled" | "failed" | "expired" };

/**
 * One merge-status poll. On `merged` the survivor session grant is
 * adopted (the initiator may have been the loser canonical). 429
 * (poll pacing) reads as `pending` so the caller's loop just waits.
 */
export async function pollTelegramMerge(code: string): Promise<TelegramMergePoll> {
  const { status, data } = await publicPost<SessionPayload & { status?: string }>(
    "/api/miniapp/auth/merge/telegram/status",
    { code },
  );
  if (status === 401) throw new ApiError(401, "Invalid merge code.");
  if (status === 429) return { status: "pending" };
  if (status >= 200 && status < 300 && data.status === "merged" && data.token) {
    return { status: "merged", grant: await adoptSession(data, status) };
  }
  const s = data.status;
  return {
    status: s === "redeemed" || s === "cancelled" || s === "failed" || s === "expired" ? s : "pending",
  };
}

/** Poll a Telegram-proof merge to completion (same transient rules
 * as awaitTelegramLink). */
export async function awaitTelegramMerge(
  code: string,
  opts: { attempts?: number; intervalMs?: number; onTick?: (p: TelegramMergePoll) => void } = {},
): Promise<TelegramMergePoll> {
  const attempts = opts.attempts ?? 40;
  const intervalMs = opts.intervalMs ?? 3000;
  let last: TelegramMergePoll = { status: "pending" };
  let gotResponse = false;
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      last = await pollTelegramMerge(code);
      gotResponse = true;
      opts.onTick?.(last);
      if (last.status !== "pending") return last;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) throw e;
      lastError = e;
    }
    if (i < attempts - 1) await sleep(intervalMs);
  }
  if (!gotResponse && lastError) throw lastError;
  return last;
}

// ── Account deletion (Phase 8) ────────────────────────────────────────────────

export type DeleteRequestResult =
  | { mode: "telegram"; code: string; deep_link: string; expires_in: number }
  | { mode: "email"; email: string }
  | { mode: "session"; providers: string[] };

interface DeleteRequestPayload {
  mode?: string;
  code?: string;
  deep_link?: string;
  expires_in?: number;
  email?: string;
  providers?: string[];
  error?: string;
}

/**
 * Start a deletion proof for the signed-in account. The backend picks
 * the strongest applicable proof (Telegram confirm / email OTP /
 * session confirm) — the client never chooses a weaker one.
 */
export async function requestAccountDeletion(): Promise<DeleteRequestResult> {
  const data = await api<DeleteRequestPayload>("/api/miniapp/account/delete/request", {
    method: "POST",
    body: "{}",
  });
  if (data.mode === "telegram" && data.code && data.deep_link) {
    return { mode: "telegram", code: data.code, deep_link: data.deep_link, expires_in: data.expires_in ?? 600 };
  }
  if (data.mode === "email" && data.email) {
    return { mode: "email", email: data.email };
  }
  if (data.mode === "session") {
    // F7: linked social providers (if any) must re-authenticate
    // freshly for the wipe; absent/empty keeps the session confirm.
    return { mode: "session", providers: Array.isArray(data.providers) ? data.providers : [] };
  }
  throw new Error("Couldn't start account deletion. Try again.");
}

export type AccountDeletePoll = { status: "pending" | "deleted" | "failed" | "cancelled" | "expired" };

/** One deletion-status poll (unauthenticated; the code is the credential). */
export async function pollAccountDeletion(code: string): Promise<AccountDeletePoll> {
  const { status, data } = await publicPost<{ status?: string }>("/api/miniapp/account/delete/status", {
    code,
  });
  if (status === 401) throw new ApiError(401, "Invalid deletion code.");
  if (status === 429) return { status: "pending" };
  const s = data.status;
  return {
    status: s === "deleted" || s === "failed" || s === "cancelled" || s === "expired" ? s : "pending",
  };
}

/** Poll a Telegram-proof deletion to completion (transient rules as merge). */
export async function awaitAccountDeletion(
  code: string,
  opts: { attempts?: number; intervalMs?: number; onTick?: (p: AccountDeletePoll) => void } = {},
): Promise<AccountDeletePoll> {
  const attempts = opts.attempts ?? 40;
  const intervalMs = opts.intervalMs ?? 3000;
  let last: AccountDeletePoll = { status: "pending" };
  let gotResponse = false;
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      last = await pollAccountDeletion(code);
      gotResponse = true;
      opts.onTick?.(last);
      if (last.status !== "pending") return last;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) throw e;
      lastError = e;
    }
    if (i < attempts - 1) await sleep(intervalMs);
  }
  if (!gotResponse && lastError) throw lastError;
  return last;
}

/** Execute an email-proof deletion (explicit confirm travels with the code). */
export async function deleteAccountWithEmail(code: string): Promise<void> {
  try {
    await api(
      "/api/miniapp/account/delete/email",
      { method: "POST", body: JSON.stringify({ code, confirm: true }) },
      { suppressUnauthorized: true },
    );
  } catch (e) {
    if (isOtpInvalidError(e)) {
      throw new ApiError(422, "Invalid or expired code. Request a new code and try again.");
    }
    throw e;
  }
}

/**
 * Execute a session-confirm deletion (app-only accounts without
 * email). When the account carries a linked social identity the
 * backend additionally requires a fresh provider token (F7) —
 * pass the proof from `getFreshAppleIdentityToken` (or a future
 * Google equivalent); without one the backend refuses.
 */
export async function deleteAccountWithSession(proof?: {
  provider: string;
  id_token: string;
  nonce: string;
}): Promise<void> {
  await api("/api/miniapp/account/delete", {
    method: "POST",
    body: JSON.stringify({ confirm: true, ...(proof ?? {}) }),
  });
}
