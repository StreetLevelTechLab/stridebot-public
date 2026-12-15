// In-app APK update check for sideloaded Android builds (preview
// channel). The release manifest lives next to the APK on R2
// (d1.streetleveltechlab.com/update.json) so publishing an update
// is: bump android.versionCode, build, hash + sign the manifest,
// upload APK + manifest — no backend deploy. Play Store
// (production channel) builds never prompt: the store owns their
// updates.
//
// Trust model (assessment F4): the manifest is an unauthenticated
// R2 object, so the app pins everything it needs to trust:
//  - the Ed25519 signature over the canonical manifest body
//    (public key pinned below; signing key lives only with the
//    operator — see scripts/sign-update-manifest.mjs),
//  - the APK host (exactly d1.streetleveltechlab.com),
//  - the APK SHA-256 inside the signed body, verified against the
//    downloaded file before Install is offered.
// Android's same-signer install rule remains the outer backstop.

import { hashes, verify } from "@noble/ed25519";
import { sha512 as nobleSha512 } from "@noble/hashes/sha2.js";

// noble/ed25519 v3 takes its hashes by configuration (ed25519
// itself only needs sha512; APK streaming SHA-256 is imported
// directly from @noble/hashes where used).
hashes.sha512 = nobleSha512;

/** Ed25519 public key (hex) pinned for update-manifest verification. */
export const APP_UPDATE_MANIFEST_PUBLIC_KEY =
  "a605d8035534c28cf51eba88c889d6a453a88bdfc89f349ef2d87854ebd8b3a8";

/** The only host an update APK may be downloaded from. */
export const APP_UPDATE_APK_HOST = "d1.streetleveltechlab.com";

export interface AppUpdateManifest {
  /** android versionCode of the latest sideload build. */
  version_code: number;
  /** Display name, e.g. "0.2.0". Falls back to the code string. */
  version_name: string;
  /** Direct APK URL (https, pinned host). */
  apk_url: string;
  /** Lowercase hex SHA-256 of the APK at apk_url (signed). */
  sha256: string;
  /** Base64url Ed25519 signature over appUpdateCanonical(this). */
  signature: string;
  changelog?: string;
  /** Builds below this versionCode get a mandatory prompt (no "Not now"). */
  mandatory_below?: number;
}

export const APP_UPDATE_MANIFEST_URL = "https://d1.streetleveltechlab.com/update.json";

/** AsyncStorage key holding the versionCode the user dismissed. */
export const UPDATE_DISMISSED_KEY = "stridebot.update.dismissedVersionCode";

/**
 * Canonical signed body: newline-joined fields in a fixed order with
 * a domain prefix. MUST stay byte-identical to
 * scripts/sign-update-manifest.mjs (pinned by unit tests).
 */
export function appUpdateCanonical(m: {
  version_code: number;
  version_name: string;
  apk_url: string;
  sha256: string;
  mandatory_below?: number;
  changelog?: string;
}): string {
  return [
    "stridebot-update-v1",
    String(m.version_code),
    m.version_name,
    m.apk_url,
    m.sha256,
    m.mandatory_below != null ? String(m.mandatory_below) : "",
    m.changelog ?? "",
  ].join("\n");
}

/**
 * Parse the embedded app.config (ExponentConstants.manifest asset
 * baked into the binary at build time) for its android.versionCode
 * + version. Fallback native-version source for binaries that
 * predate expo-application (the updater's own feature release) —
 * the embedded config reflects the installed binary even when an
 * OTA bundle (with a newer app.json) is running on top.
 */
export function parseEmbeddedAppConfig(raw: unknown): { versionCode: number; versionName: string | null } | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const cfg = obj as Record<string, unknown>;
  const android = cfg.android && typeof cfg.android === "object" ? (cfg.android as Record<string, unknown>) : null;
  const codeRaw = android?.versionCode;
  const code = typeof codeRaw === "number" ? codeRaw : typeof codeRaw === "string" ? Number.parseInt(codeRaw, 10) : NaN;
  if (!Number.isFinite(code) || code <= 0) return null;
  return {
    versionCode: code,
    versionName: typeof cfg.version === "string" && cfg.version ? cfg.version : null,
  };
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Validate an untrusted manifest payload (R2 object or anything in transit). */
export function parseAppUpdateManifest(raw: unknown): AppUpdateManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const versionCode = m.version_code;
  const apkUrl = m.apk_url;
  if (typeof versionCode !== "number" || !Number.isInteger(versionCode) || versionCode <= 0) return null;
  if (typeof apkUrl !== "string" || !apkUrl.startsWith("https://")) return null;
  try {
    if (new URL(apkUrl).host !== APP_UPDATE_APK_HOST) return null;
  } catch {
    return null;
  }
  if (typeof m.sha256 !== "string" || !SHA256_HEX_RE.test(m.sha256)) return null;
  if (typeof m.signature !== "string" || !m.signature.trim()) return null;
  return {
    version_code: versionCode,
    version_name:
      typeof m.version_name === "string" && m.version_name.trim() ? m.version_name : String(versionCode),
    apk_url: apkUrl,
    sha256: m.sha256,
    signature: m.signature.trim(),
    changelog: typeof m.changelog === "string" && m.changelog.trim() ? m.changelog : undefined,
    mandatory_below:
      typeof m.mandatory_below === "number" && Number.isFinite(m.mandatory_below)
        ? m.mandatory_below
        : undefined,
  };
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Decode standard base64 (padding optional) to bytes. Pure + tested;
 *  chunked APK hashing feeds this 3MiB-aligned slices. */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const bytes: number[] = [];
  let acc = 0;
  let accBits = 0;
  for (const ch of clean) {
    if (ch === "=") break;
    const val = B64_ALPHABET.indexOf(ch);
    if (val < 0) throw new Error("invalid base64");
    acc = (acc << 6) | val;
    accBits += 6;
    if (accBits >= 8) {
      accBits -= 8;
      bytes.push((acc >> accBits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

function base64UrlToBytes(b64url: string): Uint8Array {
  return base64ToBytes(b64url.replace(/-/g, "+").replace(/_/g, "/"));
}

/** UTF-8 encode without assuming a TextEncoder global (absent in
 *  some RN runtimes); byte-identical to TextEncoder for all inputs. */
export function utf8Bytes(s: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s);
  const encoded = unescape(encodeURIComponent(s));
  const out = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) out[i] = encoded.charCodeAt(i);
  return out;
}

/** Verify the manifest signature against the pinned public key
 *  (or a supplied hex key, for tests). Any malformed input is a
 *  verification failure — callers fail closed. */
export function verifyAppUpdateManifest(
  m: AppUpdateManifest,
  publicKeyHex: string = APP_UPDATE_MANIFEST_PUBLIC_KEY,
): boolean {
  try {
    const signature = base64UrlToBytes(m.signature);
    const publicKey = hexToBytes(publicKeyHex);
    if (signature.length !== 64 || publicKey.length !== 32) return false;
    return verify(signature, utf8Bytes(appUpdateCanonical(m)), publicKey);
  } catch {
    return false;
  }
}

/**
 * Prompt decision: newer build available and not dismissed for that
 * version — unless the install is below the mandatory floor, which
 * always prompts (dismissal does not apply).
 */
export function shouldShowAppUpdate(
  manifest: AppUpdateManifest,
  nativeVersionCode: number,
  dismissedVersionCode: number | null,
): boolean {
  if (manifest.version_code <= nativeVersionCode) return false;
  if (manifest.mandatory_below != null && nativeVersionCode < manifest.mandatory_below) return true;
  return dismissedVersionCode !== manifest.version_code;
}
