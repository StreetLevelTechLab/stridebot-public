import Constants from "expo-constants";

/**
 * Bot API origin. Resolution order:
 * 1. EXPO_PUBLIC_API_BASE_URL (build-time env, e.g. EAS profiles)
 * 2. app.json expo.extra.apiBaseUrl (per-environment config)
 * 3. "" — same-origin (only correct for `expo export` web deploys
 *    served from the bot origin; native builds must set 1 or 2).
 */
const fromEnv = process.env.EXPO_PUBLIC_API_BASE_URL ?? "";
const fromExtra = (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined) ?? "";

export const API_BASE = (fromEnv || fromExtra).replace(/\/$/, "");
