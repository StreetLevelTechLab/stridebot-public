// Tactile feedback (Tier 2): lazy-loaded expo-haptics (appLock
// pattern — test graphs and Expo Go never hard-require the native
// module), web is a no-op, and every failure is swallowed: haptics
// are garnish, never a crash path.
//
// Android: the impact/selection/notification primitives are raw
// Vibrator waveforms at low amplitudes (selection/light ≈ 30/255)
// that many devices render imperceptible — device report: the
// subtle tick was never felt at all. Expo's own guidance is to use
// performAndroidHapticsAsync there: framework predefined effects
// via View.performHapticFeedback, scaled by the system haptic
// engine, no VIBRATE permission needed. Waveforms remain only as
// the fallback when a predefined effect is unsupported on the OS
// version (Confirm/Reject need API 30+). iOS uses the native
// feedback generators throughout.

import { Platform } from "react-native";

type HapticsModule = typeof import("expo-haptics");

let modulePromise: Promise<HapticsModule | null> | null = null;

function loadHaptics(): Promise<HapticsModule | null> {
  modulePromise ??= import("expo-haptics").catch(() => null);
  return modulePromise;
}

async function fire(fn: (h: HapticsModule) => Promise<unknown>): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const haptics = await loadHaptics();
    if (haptics) await fn(haptics);
  } catch {
    // No haptics hardware / module unavailable — stay silent.
  }
}

/**
 * Android predefined effect with waveform fallback: if the
 * framework effect is unsupported (older OS), fall through to the
 * Vibrator waveform primitive. The fallback await may itself
 * reject — fire()'s catch swallows it.
 */
async function androidEffect(
  h: HapticsModule,
  type: Parameters<HapticsModule["performAndroidHapticsAsync"]>[0],
  fallback: () => Promise<unknown>,
): Promise<void> {
  try {
    await h.performAndroidHapticsAsync(type);
  } catch {
    await fallback();
  }
}

/** Light tap — message sent. */
export function hapticTap(): void {
  void fire(async (h) => {
    if (Platform.OS === "android") {
      await androidEffect(h, h.AndroidHaptics.Context_Click, () =>
        h.impactAsync(h.ImpactFeedbackStyle.Light),
      );
      return;
    }
    await h.impactAsync(h.ImpactFeedbackStyle.Light);
  });
}

/** Selection tick — tab / mode switch. */
export function hapticSelect(): void {
  void fire(async (h) => {
    if (Platform.OS === "android") {
      await androidEffect(h, h.AndroidHaptics.Clock_Tick, () => h.selectionAsync());
      return;
    }
    await h.selectionAsync();
  });
}

/** Success buzz — app-lock unlock. */
export function hapticSuccess(): void {
  void fire(async (h) => {
    if (Platform.OS === "android") {
      await androidEffect(h, h.AndroidHaptics.Confirm, () =>
        h.notificationAsync(h.NotificationFeedbackType.Success),
      );
      return;
    }
    await h.notificationAsync(h.NotificationFeedbackType.Success);
  });
}

/** Error buzz — failed send / failed sign-in. */
export function hapticError(): void {
  void fire(async (h) => {
    if (Platform.OS === "android") {
      await androidEffect(h, h.AndroidHaptics.Reject, () =>
        h.notificationAsync(h.NotificationFeedbackType.Error),
      );
      return;
    }
    await h.notificationAsync(h.NotificationFeedbackType.Error);
  });
}
