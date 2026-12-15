import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { SessionGrant, SessionStorage } from "@stridebot/contract/session";
import { APP_LOCK_ENABLED_KEY, loadAppLockEnabled } from "./appLock";

const SESSION_KEY = "stridebot-session";
const APP_ID_KEY = "stridebot-app-id";

/**
 * Session persistence: platform keychain/keystore on native.
 * SecureStore's web implementation is a localStorage shim (and was
 * broken in this SDK — `setValueWithKeyAsync is not a function` at
 * runtime), so web uses localStorage directly with the same shape.
 */
/**
 * SecureStore options when the app lock is on: the grant item is
 * bound to OS user verification (Secure Enclave / Keystore
 * auth-required keys), so reading it prompts once per load — that
 * prompt IS the unlock (no second UI prompt; see Root/LockScreen).
 * Reads/writes must always use the same binding the item was stored
 * with, hence the pref is consulted on every operation.
 */
async function sessionLockOptions(): Promise<
  { requireAuthentication: true; authenticationPrompt: string } | undefined
> {
  if (Platform.OS === "web") return undefined;
  return (await loadAppLockEnabled())
    ? { requireAuthentication: true, authenticationPrompt: "Unlock StrideBot" }
    : undefined;
}

/**
 * Re-store the grant with (bound=true) or without (bound=false) the
 * biometric binding, for Settings app-lock toggles. Delete + set:
 * the binding is decided at write time (Android prompts on the set;
 * iOS prompts on read/update of an existing bound item).
 */
export async function migrateSessionStorageLock(bound: boolean, grant: SessionGrant): Promise<void> {
  if (Platform.OS === "web") return;
  await SecureStore.deleteItemAsync(SESSION_KEY);
  await SecureStore.setItemAsync(
    SESSION_KEY,
    JSON.stringify(grant),
    bound ? { requireAuthentication: true, authenticationPrompt: "Unlock StrideBot" } : undefined,
  );
}

let expoGoCache: boolean | null = null;

/**
 * Expo Go detection for the bound-item cleanup below (same signal as
 * appLock.isExpoGo, duplicated as a tiny local check because this
 * module sits below appLock in the import graph and a static
 * expo-constants import here would break non-native test files).
 */
async function isExpoGoEnvironment(): Promise<boolean> {
  if (expoGoCache) return true;
  try {
    const Constants = (await import("expo-constants")).default;
    expoGoCache =
      Constants?.executionEnvironment === "storeClient" || Constants?.appOwnership === "expo";
  } catch {
    expoGoCache = false;
  }
  return expoGoCache;
}

export const secureSessionStorage: SessionStorage = {
  async load() {
    if (Platform.OS === "web") {
      try {
        const raw = globalThis.localStorage?.getItem(SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as SessionGrant;
        return typeof parsed.token === "string" && typeof parsed.expiresAt === "number" ? parsed : null;
      } catch {
        return null;
      }
    }
    // Expo Go cleanup: an item stored auth-bound (lock enabled during
    // an earlier Expo Go session) cannot be plain-read there — the
    // ACL evaluation itself kills the Expo Go process, crash-looping
    // every launch before sign-in can render. Deleting the item
    // (no auth needed to delete) and returning null lands on the
    // sign-in screen, whose save then stores plain. Only fires when
    // the raw pref says the lock was ever on in this install.
    if (await isExpoGoEnvironment()) {
      const rawPref = await AsyncStorage.getItem(APP_LOCK_ENABLED_KEY).catch(() => null);
      if (rawPref === "1") {
        await SecureStore.deleteItemAsync(SESSION_KEY).catch(() => {});
        return null;
      }
    }
    const lockBound = (await sessionLockOptions()) !== undefined;
    let raw: string | null;
    try {
      raw = await SecureStore.getItemAsync(
        SESSION_KEY,
        lockBound ? { requireAuthentication: true, authenticationPrompt: "Unlock StrideBot" } : undefined,
      );
    } catch {
      // Auth-required read failed (user cancelled the OS prompt, or
      // enrollment changed and the key was invalidated). With the
      // lock on this must surface as "locked" so the gate re-locks
      // instead of treating it as a missing/corrupt session and
      // bouncing to sign-in. Unlocked storage keeps the old
      // swallow-to-null corruption behaviour.
      if (lockBound) throw new Error("locked");
      return null;
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as SessionGrant;
      return typeof parsed.token === "string" && typeof parsed.expiresAt === "number" ? parsed : null;
    } catch {
      return null;
    }
  },
  async save(grant) {
    if (Platform.OS === "web") {
      globalThis.localStorage?.setItem(SESSION_KEY, JSON.stringify(grant));
    } else {
      await SecureStore.setItemAsync(
        SESSION_KEY,
        JSON.stringify(grant),
        await sessionLockOptions(),
      );
    }
  },
  async clear() {
    if (Platform.OS === "web") {
      globalThis.localStorage?.removeItem(SESSION_KEY);
    } else {
      await SecureStore.deleteItemAsync(SESSION_KEY);
    }
  },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Stable per-install app identity (Phase 2 `app` interface). Generated
 * once (expo-crypto — a real CSPRNG, never Math.random: this UUID is
 * half of the linking credential), persisted in AsyncStorage; the same
 * UUID is presented on every sign-in/link call from this install so the
 * backend resolves one canonical account instead of minting a new one
 * per launch. Single-flighted: concurrent first calls (e.g. OTP verify
 * racing a Telegram-link request) must not mint two UUIDs and persist
 * one — the orphan's identity would link to a throwaway account. A
 * stored value that is not a UUID (corruption, older buggy build) is
 * regenerated: the backend rejects non-UUID app ids, and a permanently
 * invalid persisted id would wedge sign-in forever.
 */
let appIdInFlight: Promise<string> | null = null;
export function getAppId(): Promise<string> {
  if (!appIdInFlight) {
    appIdInFlight = (async () => {
      const existing = await AsyncStorage.getItem(APP_ID_KEY);
      if (existing && UUID_RE.test(existing)) return existing;
      const created = Crypto.randomUUID();
      await AsyncStorage.setItem(APP_ID_KEY, created);
      return created;
    })().finally(() => {
      appIdInFlight = null;
    });
  }
  return appIdInFlight;
}

// ── Handled push-notification dedupe (Phase 7) ──────────────────────────────
// getLastNotificationResponseAsync can return the same tap response on
// every cold start; persisting the handled identifier keeps a past tap
// from re-routing the shell on each launch.

const HANDLED_NOTIFICATION_KEY = "stridebot-handled-notification";

export async function getHandledNotificationId(): Promise<string | null> {
  try {
    return (await AsyncStorage.getItem(HANDLED_NOTIFICATION_KEY)) || null;
  } catch {
    return null;
  }
}

export async function setHandledNotificationId(id: string): Promise<void> {
  try {
    await AsyncStorage.setItem(HANDLED_NOTIFICATION_KEY, id);
  } catch {
    // Dedupe is best-effort; the in-memory guard still applies per launch.
  }
}

// ── UI-state persistence (mode, drafts, scroll) ─────────────────────────────

const UI_STATE_KEY = "stridebot-ui-state";

export interface PersistedUiState {
  mode?: "chat" | "app";
  appScreen?: string;
  chatDraft?: string;
  scrollOffsets?: Record<string, number>;
  themeChoice?: string;
  /** Epoch ms of the newest chat message the user has seen at the
   * bottom of the thread; drives the "New" divider/tags on next open. */
  lastSeenChatTs?: number;
}

export async function loadUiState(): Promise<PersistedUiState> {
  try {
    const raw = await AsyncStorage.getItem(UI_STATE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    // A non-object payload (corruption) must not poison the RMW merge.
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as PersistedUiState)
      : {};
  } catch {
    return {};
  }
}

let saveQueue: Promise<void> = Promise.resolve();

/**
 * Serialized read-modify-write: concurrent patches (draft keystrokes,
 * scroll debounce, mode switches) must not clobber each other.
 */
export function saveUiState(patch: Partial<PersistedUiState>): Promise<void> {
  saveQueue = saveQueue.then(async () => {
    try {
      const current = await loadUiState();
      await AsyncStorage.setItem(UI_STATE_KEY, JSON.stringify({ ...current, ...patch }));
    } catch {
      /* persistence is best-effort */
    }
  });
  return saveQueue;
}
