// Push registration + notification listeners (Phase 7, spec §5).
//
// Delivery is Expo Push Service (fronts APNs/FCM); the Go scheduler
// sends to the tokens registered here. Registration is best-effort by
// design: any failure (permission denied, Expo Go without a project
// id, emulator, web) leaves the app fully functional — the inbox still
// carries every message when the user next opens the app. Native APIs
// load lazily behind Platform guards so the web export never touches
// them (web has no push token flow in v1).

import { Platform } from "react-native";
import { api } from "./api";
import { getAppId, getHandledNotificationId, setHandledNotificationId } from "./storage";

let currentToken: string | null = null;
let handlerInstalled = false;
let lastHandledResponseId: string | null = null;
// Last registration attempt outcome, surfaced by Settings →
// Notifications diagnostics. Registration used to fail completely
// silently (every error swallowed), which made "no push until the
// app is opened" undiagnosable on-device: a build without Firebase
// config rejects the token fetch, permission may be denied, etc.
let lastPermissionStatus: string | null = null;
let lastRegisterError: string | null = null;

export function currentPushToken(): string | null {
  return currentToken;
}

/** Android channel for proactive notifications (HIGH importance =
 * heads-up). Matches the Go sender's channelId. */
export const ANDROID_ALERTS_CHANNEL_ID = "alerts";

export interface PushRegistrationState {
  permissionStatus: string | null;
  token: string | null;
  error: string | null;
}

export function getPushRegistrationState(): PushRegistrationState {
  return { permissionStatus: lastPermissionStatus, token: currentToken, error: lastRegisterError };
}

export interface PushRegisterBody {
  token: string;
  platform: string;
  app_id: string;
}

/** Pure payload builder for POST /api/miniapp/push/register (unit tested). */
export function buildRegisterBody(token: string, platform: string, appId: string): PushRegisterBody {
  return { token, platform, app_id: appId };
}

type NotificationsModule = typeof import("expo-notifications");

async function loadNotifications(): Promise<NotificationsModule> {
  return import("expo-notifications");
}

function installForegroundHandler(Notifications: NotificationsModule): void {
  if (handlerInstalled) return;
  handlerInstalled = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: true,
    }),
  });
}

async function expoProjectId(): Promise<string | undefined> {
  try {
    const Constants = (await import("expo-constants")).default;
    const projectId = Constants?.expoConfig?.extra?.eas?.projectId;
    return typeof projectId === "string" && projectId ? projectId : undefined;
  } catch {
    // No EAS project (Expo Go dev): tokens may still mint in Expo Go;
    // standalone builds get their projectId from eas.json (Phase 8).
    return undefined;
  }
}

/**
 * Ask permission (once — the OS owns re-prompts) and register this
 * installation's Expo push token with the backend. Returns the token
 * or null. Never throws.
 */
export async function registerDevicePush(): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try {
    lastRegisterError = null;
    const Notifications = await loadNotifications();
    installForegroundHandler(Notifications);

    let perms = await Notifications.getPermissionsAsync();
    if (perms.status !== "granted") {
      perms = await Notifications.requestPermissionsAsync();
    }
    lastPermissionStatus = perms.status;
    if (perms.status !== "granted") {
      lastRegisterError = "Notification permission is not granted for StrideBot";
      return null;
    }

    if (Platform.OS === "android") {
      // HIGH-importance "alerts" channel (heads-up): Android locks a
      // channel's importance at creation, so the legacy DEFAULT
      // "default" channel can never be upgraded — new pushes target
      // "alerts" instead. "default" is still created for rollback.
      await Notifications.setNotificationChannelAsync(ANDROID_ALERTS_CHANNEL_ID, {
        name: "StrideBot alerts",
        importance: Notifications.AndroidImportance.HIGH,
      });
      await Notifications.setNotificationChannelAsync("default", {
        name: "StrideBot",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    const projectId = await expoProjectId();
    const resp = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    const token = resp?.data;
    if (!token) {
      lastRegisterError = "No device push token returned (this build may be missing Firebase config)";
      return null;
    }
    currentToken = token;

    const appId = await getAppId().catch(() => "");
    await api("/api/miniapp/push/register", {
      method: "POST",
      body: JSON.stringify(buildRegisterBody(token, Platform.OS, appId)),
    });
    return token;
  } catch (e) {
    // Recorded for Settings diagnostics instead of swallowed whole:
    // the native message names the actual cause (e.g. a missing
    // google-services.json in this build when FCM is unconfigured).
    lastRegisterError = e instanceof Error ? e.message : String(e);
    return null;
  }
}

/** Detach this installation's token (sign-out). Best-effort, never throws. */
export async function unregisterCurrentPush(): Promise<void> {
  const token = currentToken;
  if (!token) return;
  currentToken = null;
  try {
    await api("/api/miniapp/push/unregister", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  } catch {
    // Session may already be gone; the server-side row is harmless —
    // the next sign-in on this install moves the token to that account.
  }
}

/** Mirror the unread inbox count onto the home-screen badge (native only). */
export async function syncPushBadge(count: number): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const Notifications = await loadNotifications();
    await Notifications.setBadgeCountAsync(Math.max(0, Math.floor(count)));
  } catch {
    // Badge is cosmetic; never surface failures.
  }
}

export interface PushListenerHandlers {
  /** A notification was tapped (warm or cold start). Payload is raw data. */
  onTap: (data: unknown) => void;
  /** A notification arrived while the app was foregrounded. */
  onForeground?: () => void;
}

/**
 * Wire tap/foreground listeners. Resolves to a cleanup function.
 * A cold-start tap (app launched from a notification) is delivered
 * exactly once via the last-response check.
 */
export async function initPushListeners(handlers: PushListenerHandlers): Promise<() => void> {
  if (Platform.OS === "web") return () => {};
  try {
    const Notifications = await loadNotifications();
    installForegroundHandler(Notifications);

    const subs: { remove: () => void }[] = [];
    subs.push(
      Notifications.addNotificationResponseReceivedListener((resp) => {
        lastHandledResponseId = resp.notification.request.identifier;
        void setHandledNotificationId(resp.notification.request.identifier);
        handlers.onTap(resp.notification.request.content.data);
      }),
    );
    if (handlers.onForeground) {
      subs.push(
        Notifications.addNotificationReceivedListener(() => {
          handlers.onForeground?.();
        }),
      );
    }

    // Cold-start tap: deliver once per notification identifier — across
    // listener re-inits in this launch (memory) AND across app restarts
    // (persisted), because the last-response slot otherwise replays the
    // same tap on every cold start and would yank the shell to the
    // inbox long after the user moved on.
    const persistedHandledId = await getHandledNotificationId().catch(() => null);
    const last = await Notifications.getLastNotificationResponseAsync().catch(() => null);
    if (
      last &&
      last.notification.request.identifier !== lastHandledResponseId &&
      last.notification.request.identifier !== persistedHandledId
    ) {
      lastHandledResponseId = last.notification.request.identifier;
      void setHandledNotificationId(last.notification.request.identifier);
      handlers.onTap(last.notification.request.content.data);
    }

    return () => {
      for (const sub of subs) sub.remove();
    };
  } catch {
    return () => {};
  }
}
