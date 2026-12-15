// In-app APK update state for sideloaded (preview-channel) Android
// builds. The check/download/install flow lives here (Shell-level
// hook, so a download keeps running while the user navigates away);
// Settings renders the card. No dialogs or floating pills ever
// cover the chat — the Settings dock tab shows a dot while an
// update is available. Gated to bare Android preview builds only:
// Expo Go, web/iOS, dev builds, and Play Store (production
// channel) builds never check. JS-only changes ship via EAS
// Update; this path is for native/versionCode changes.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import {
  APP_UPDATE_MANIFEST_URL,
  UPDATE_DISMISSED_KEY,
  base64ToBytes,
  parseAppUpdateManifest,
  parseEmbeddedAppConfig,
  shouldShowAppUpdate,
  verifyAppUpdateManifest,
  type AppUpdateManifest,
} from "./appUpdate";

export interface AppUpdateState {
  manifest: AppUpdateManifest | null;
  mandatory: boolean;
  downloading: boolean;
  ready: boolean;
  progress: number;
  error: string | null;
  /** Last check failure category (null = no failure recorded). */
  checkError: "network" | "unverified" | "failed" | null;
  /** True while a check's fetch attempts are in flight. */
  checking: boolean;
  /** Newest verified manifest versionCode seen, even when dismissed. */
  latestVersionCode: number | null;
  /** This build's native versionCode (null until the first check). */
  currentVersionCode: number | null;
  /** This build's native versionName (null until the first check). */
  nativeAppVersion: string | null;
  /** False when this binary lacks the updater's native modules
   * (pre-updater builds): the card offers a website download
   * instead of an in-app install it cannot perform. */
  canSelfInstall: boolean;
  startDownload: () => void;
  cancelDownload: () => void;
  install: () => void;
  dismiss: () => void;
  /** Re-surface a dismissed update (clears the dismissal). */
  reshow: () => void;
}

/** Stream-hash the downloaded APK (3MiB chunks) and compare against
 *  the manifest's signed SHA-256. Any read failure is a mismatch —
 *  Install stays unavailable rather than trusting partial bytes. */
async function apkMatchesManifest(
  FileSystem: { getInfoAsync: typeof import("expo-file-system/legacy").getInfoAsync; readAsStringAsync: typeof import("expo-file-system/legacy").readAsStringAsync; EncodingType: typeof import("expo-file-system/legacy").EncodingType },
  dest: string,
  expectedSha256Hex: string,
): Promise<boolean> {
  try {
    const { sha256 } = await import("@noble/hashes/sha2.js");
    const hasher = sha256.create();
    const info = await FileSystem.getInfoAsync(dest);
    if (!info.exists || info.size <= 0) return false;
    const CHUNK = 3 * 1024 * 1024;
    for (let pos = 0; pos < info.size; pos += CHUNK) {
      const b64 = await FileSystem.readAsStringAsync(dest, {
        encoding: FileSystem.EncodingType.Base64,
        position: pos,
        length: Math.min(CHUNK, info.size - pos),
      });
      hasher.update(base64ToBytes(b64));
    }
    const digest = hasher.digest();
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    return hex === expectedSha256Hex;
  } catch {
    return false;
  }
}

/**
 * Native binary version, preferring expo-application. Binaries
 * that predate the updater feature have no expo-application
 * native module (the dynamic import throws) — fall back to the
 * embedded app.config asset (ExponentConstants.manifest), which
 * every Expo binary carries and which reflects the installed
 * binary even under an OTA bundle.
 */
async function resolveNativeVersion(): Promise<{ code: number | null; name: string | null; viaApplication: boolean }> {
  try {
    const Application = await import("expo-application");
    const code = Number.parseInt(Application.nativeBuildVersion ?? "", 10);
    if (Number.isFinite(code) && code > 0) {
      return { code, name: Application.nativeApplicationVersion ?? null, viaApplication: true };
    }
  } catch {
    // fall through to the embedded-config fallback
  }
  try {
    // ExponentConstants via expo-modules-core's registry (the same
    // lookup expo-constants itself uses). The legacy RN NativeModules
    // registry does not reliably expose Expo modules on the new
    // architecture — that was the bug in the first fallback draft.
    const { requireOptionalNativeModule } = await import("expo-modules-core");
    const EC = requireOptionalNativeModule<{ manifest?: unknown }>("ExponentConstants");
    const parsed = parseEmbeddedAppConfig(EC?.manifest);
    if (parsed) return { code: parsed.versionCode, name: parsed.versionName, viaApplication: false };
  } catch {
    // no readable native version source on this binary
  }
  return { code: null, name: null, viaApplication: false };
}

/** True when the binary carries the download+install native modules. */
async function probeSelfInstall(viaApplication: boolean): Promise<boolean> {
  if (!viaApplication) return false;
  try {
    const FileSystem = await import("expo-file-system/legacy");
    if (typeof FileSystem.DownloadResumable !== "function" || !FileSystem.cacheDirectory) return false;
    const IntentLauncher = await import("expo-intent-launcher");
    return typeof IntentLauncher.startActivityAsync === "function";
  } catch {
    return false;
  }
}

export function useAppUpdate(): AppUpdateState {
  const [manifest, setManifest] = useState<AppUpdateManifest | null>(null);
  const [mandatory, setMandatory] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<"network" | "unverified" | "failed" | null>(null);
  const [checking, setChecking] = useState(false);
  const [latestVersionCode, setLatestVersionCode] = useState<number | null>(null);
  const [currentVersionCode, setCurrentVersionCode] = useState<number | null>(null);
  const [nativeAppVersion, setNativeAppVersion] = useState<string | null>(null);
  const [canSelfInstall, setCanSelfInstall] = useState(true);
  const lastParsedRef = useRef<AppUpdateManifest | null>(null);
  const currentCodeRef = useRef<number | null>(null);
  const resumableRef = useRef<{ pauseAsync: () => Promise<unknown> } | null>(null);
  const destRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);
  const checkingRef = useRef(false);

  const check = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      if (Platform.OS !== "android") return;
      const Constants = (await import("expo-constants")).default;
      if (Constants.executionEnvironment === "storeClient" || Constants.appOwnership === "expo") return;
      const Updates = (await import("expo-updates")).default;
      if (Updates.channel !== "preview") return;
      const native = await resolveNativeVersion();
      if (native.code == null) {
        setCheckError("failed");
        return;
      }
      const nativeCode = native.code;
      setCurrentVersionCode(nativeCode);
      setNativeAppVersion(native.name);
      currentCodeRef.current = nativeCode;
      setCanSelfInstall(await probeSelfInstall(native.viaApplication));
      setChecking(true);
      // Cache-bust: the manifest is tiny and must not sit stale in
      // an edge cache after a release is published. One retry rides
      // out transient DNS/CDN hiccups (a single silent failure here
      // previously read as "no update exists"). Per-attempt abort
      // timeouts bound a hung DNS lookup so the outcome always
      // settles into a recorded category instead of limbo.
      let res: Response | null = null;
      for (let attempt = 0; attempt < 2 && !res; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          const next = await fetch(`${APP_UPDATE_MANIFEST_URL}?t=${Date.now()}`, {
            headers: { Accept: "application/json" },
            signal: controller.signal,
          });
          if (next.ok) res = next;
        } catch {
          res = null;
        } finally {
          clearTimeout(timer);
        }
      }
      if (!res) {
        setCheckError("network");
        console.warn("[appupdate] manifest fetch failed");
        return;
      }
      const parsed = parseAppUpdateManifest(await res.json().catch(() => null));
      if (!parsed) {
        setCheckError("unverified");
        console.warn("[appupdate] manifest parse failed");
        return;
      }
      // F4: the manifest is an unauthenticated R2 object — only a
      // correctly signed body (pinned Ed25519 key) may reach the UI.
      if (!verifyAppUpdateManifest(parsed)) {
        setCheckError("unverified");
        console.warn("[appupdate] manifest signature verification failed");
        return;
      }
      setCheckError(null);
      setLatestVersionCode(parsed.version_code);
      setCurrentVersionCode(nativeCode);
      lastParsedRef.current = parsed;
      currentCodeRef.current = nativeCode;
      const dismissedRaw = await AsyncStorage.getItem(UPDATE_DISMISSED_KEY).catch(() => null);
      const dismissed = dismissedRaw ? Number.parseInt(dismissedRaw, 10) : null;
      if (shouldShowAppUpdate(parsed, nativeCode, Number.isFinite(dismissed) ? dismissed : null)) {
        setMandatory(parsed.mandatory_below != null && nativeCode < parsed.mandatory_below);
        setManifest(parsed);
      }
    } catch (e) {
      // Background check failures stay off the chat surface, but are
      // recorded for the Settings diagnostics row (never silent).
      console.warn("[appupdate] check failed", e);
      setCheckError((prev) => prev ?? "failed");
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => sub.remove();
  }, [check]);

  const reshow = useCallback(() => {
    const m = lastParsedRef.current;
    if (!m) return;
    void AsyncStorage.removeItem(UPDATE_DISMISSED_KEY).catch(() => {});
    const code = currentCodeRef.current;
    setMandatory(m.mandatory_below != null && code != null && code < m.mandatory_below);
    setManifest(m);
  }, []);

  const dismiss = useCallback(() => {
    setManifest((m) => {
      if (m) void AsyncStorage.setItem(UPDATE_DISMISSED_KEY, String(m.version_code)).catch(() => {});
      return null;
    });
    setReady(false);
    setError(null);
  }, []);

  const cancelDownload = useCallback(async () => {
    // Flag first: the in-flight download promise settles right after
    // pause() and must not surface as a spurious download error.
    cancelledRef.current = true;
    try {
      await resumableRef.current?.pauseAsync();
    } catch {
      // Already finished/failed — state cleanup below is enough.
    }
    setDownloading(false);
  }, []);

  const install = useCallback(async () => {
    const dest = destRef.current;
    if (!dest || !manifest) return;
    try {
      const Application = await import("expo-application");
      const appId = Application.applicationId;
      if (!appId) throw new Error("no application id");
      const fileName = dest.split("/").pop() ?? "";
      // expo-file-system ships FileSystemFileProvider with a
      // cache-path entry — its content URI is
      // content://<applicationId>.FileSystemFileProvider/cached_expo_files/<file>.
      const contentUri = `content://${appId}.FileSystemFileProvider/cached_expo_files/${fileName}`;
      const IntentLauncher = await import("expo-intent-launcher");
      await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
        data: contentUri,
        flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
        type: "application/vnd.android.package-archive",
      });
      // The user acted on this version (installed or backed out of
      // the installer): record dismissal so foreground checks don't
      // resurface the same release. Mandatory builds still
      // re-surface via shouldShowAppUpdate's floor rule.
      await AsyncStorage.setItem(UPDATE_DISMISSED_KEY, String(manifest.version_code)).catch(() => {});
      setManifest(null);
      setReady(false);
    } catch {
      setError("Couldn't open the installer. Try again, or download from the website.");
    }
  }, [manifest]);

  const startDownload = useCallback(async () => {
    if (!manifest || downloading) return;
    setError(null);
    setReady(false);
    setDownloading(true);
    setProgress(0);
    cancelledRef.current = false;
    try {
      const FileSystem = await import("expo-file-system/legacy");
      if (!FileSystem.cacheDirectory) throw new Error("no cache directory");
      const dest = `${FileSystem.cacheDirectory}stridebot-update-${manifest.version_code}.apk`;
      destRef.current = dest;
      const resumable = new FileSystem.DownloadResumable(manifest.apk_url, dest, {}, (p) => {
        if (p.totalBytesExpectedToWrite > 0) {
          setProgress(Math.min(1, p.totalBytesWritten / p.totalBytesExpectedToWrite));
        }
      });
      resumableRef.current = resumable;
      const result = await resumable.downloadAsync();
      if (cancelledRef.current) return;
      if (!result || result.status < 200 || result.status >= 300) {
        throw new Error("download failed");
      }
      // F4: verify the downloaded bytes against the SHA-256 inside
      // the signed manifest before Install is offered. The file is
      // hashed in 3MiB-aligned chunks (multiple of 3 keeps each
      // base64 slice independently decodable) so an ~80MB APK never
      // sits whole in JS memory.
      if (!(await apkMatchesManifest(FileSystem, dest, manifest.sha256))) {
        if (cancelledRef.current) return;
        setError("Downloaded update didn't match the signed release. Please try again.");
        return;
      }
      if (cancelledRef.current) return;
      setReady(true);
    } catch {
      if (cancelledRef.current) return;
      setError("Couldn't download the update. Check your connection and try again.");
    } finally {
      if (!cancelledRef.current) setDownloading(false);
      resumableRef.current = null;
    }
  }, [manifest, downloading]);

  return {
    manifest,
    mandatory,
    downloading,
    ready,
    progress,
    error,
    checkError,
    checking,
    latestVersionCode,
    currentVersionCode,
    nativeAppVersion,
    canSelfInstall,
    startDownload: () => void startDownload(),
    cancelDownload: () => void cancelDownload(),
    install: () => void install(),
    dismiss,
    reshow,
  };
}
