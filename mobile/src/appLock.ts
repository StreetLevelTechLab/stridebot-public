import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

// expo-local-authentication is imported lazily inside the functions
// below (dynamic import): it pulls in Expo core, which would break
// every non-native test that transitively imports storage.ts (they
// would need the module mocked just to import a preference helper),
// and lock-disabled users never pay its load cost.

/**
 * App lock: local OS verification (biometrics / device credential)
 * gating the app UI. There is no server credential and no stored
 * secret of ours — the OS verifies the user, we only remember the
 * on/off preference. Two layers when enabled: (1) the Root lock
 * screen keeps the session gate inactive while locked, and (2) the
 * session grant's SecureStore item is auth-bound
 * (`requireAuthentication`, storage.ts), so reading the token is
 * itself the OS prompt — one prompt per unlock, no double-prompt.
 * Cancelling that prompt surfaces as Error("locked") and re-locks.
 * Residuals, honestly: the grant still lives in process memory after
 * unlock (standard for session managers), and enrollment changes
 * can invalidate the bound key — the lock screen's recovery action
 * (discard session, sign in again) is the escape hatch, never a
 * brick. Server-side revocation remains the control against a
 * compromised device.
 */
export const APP_LOCK_ENABLED_KEY = "stridebot.appLock.enabled";

let expoGoCache: boolean | null = null;
/**
 * True inside Expo Go. The auth-bound SecureStore read
 * (requireAuthentication) is unsupported there — no Face ID usage
 * description for that path — and attempting it can terminate the
 * Expo Go process, which then crash-loops on every launch while the
 * bound item persists. Lazy-imported (expo-constants pulls Expo core
 * into the graph) and cached; any import failure reads as not-Go.
 */
async function isExpoGo(): Promise<boolean> {
  // Positive results are cached (environment never changes at
  // runtime); negatives re-check cheaply via the module cache.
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

export async function loadAppLockEnabled(): Promise<boolean> {
  // Web has no OS verification prompt (promptAppUnlock always fails
  // there): never report enabled on web, or the lock screen would
  // brick the web build with no way through. Expo Go likewise
  // reports disabled: an already-bound item from an earlier Expo Go
  // enable then reads as plain (fails cleanly to sign-in, whose save
  // overwrites it plain) instead of prompting into a native crash.
  if (Platform.OS === "web" || (await isExpoGo())) return false;
  try {
    return (await AsyncStorage.getItem(APP_LOCK_ENABLED_KEY)) === "1";
  } catch {
    return false;
  }
}

export async function saveAppLockEnabled(enabled: boolean): Promise<void> {
  try {
    if (enabled) await AsyncStorage.setItem(APP_LOCK_ENABLED_KEY, "1");
    else await AsyncStorage.removeItem(APP_LOCK_ENABLED_KEY);
  } catch {
    /* preference only — a failed write just falls back to unlocked */
  }
}

/** Pure capability rule (unit-tested): native platform + hardware + enrollment. */
export function appLockAvailable(platformOs: string, hasHardware: boolean, enrolled: boolean): boolean {
  return platformOs !== "web" && hasHardware && enrolled;
}

export async function canEnableAppLock(): Promise<boolean> {
  if (Platform.OS === "web" || (await isExpoGo())) return false;
  try {
    const LocalAuthentication = await import("expo-local-authentication");
    return appLockAvailable(
      Platform.OS,
      await LocalAuthentication.hasHardwareAsync(),
      await LocalAuthentication.isEnrolledAsync(),
    );
  } catch {
    return false;
  }
}

/**
 * Prompt for OS verification. `disableDeviceFallback: false` lets the
 * device passcode/PIN stand in when biometrics are unavailable or
 * repeatedly fail (platform-managed, no credential of ours involved).
 */
export async function promptAppUnlock(message = "Unlock StrideBot"): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    const LocalAuthentication = await import("expo-local-authentication");
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: message,
      cancelLabel: "Cancel",
      fallbackLabel: "Use passcode",
      disableDeviceFallback: false,
    });
    return result.success;
  } catch {
    return false;
  }
}
