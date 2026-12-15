#!/usr/bin/env node
// Sign an APK-update manifest for the in-app updater (assessment F4).
//
// Usage (from mobile/):
//   node scripts/sign-update-manifest.mjs <manifest.json> <signed.json> [--apk <path-to-apk>]
//
// manifest.json fields: version_code, version_name, apk_url,
// sha256 (or --apk to compute it), changelog?, mandatory_below?.
// The private key comes from $UPDATE_SIGNING_PRIVATE_KEY_HEX (64 hex
// chars) or $UPDATE_SIGNING_KEY_FILE (default
// ~/.stridebot-update-signing.key). The private key must NEVER be
// committed — it lives only with the operator; the app pins the
// public key in src/appUpdate.ts (APP_UPDATE_MANIFEST_PUBLIC_KEY).
//
// The canonical body MUST stay byte-identical to appUpdateCanonical
// in src/appUpdate.ts (pinned by unit tests there).

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { hashes, sign } from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";

hashes.sha256 = sha256;
hashes.sha512 = sha512;

const [, , inputPath, outputPath, ...rest] = process.argv;
if (!inputPath || !outputPath) {
  console.error("usage: sign-update-manifest.mjs <manifest.json> <signed.json> [--apk <path>]");
  process.exit(2);
}
let apkPath = null;
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--apk" && rest[i + 1]) apkPath = rest[++i];
}

const manifest = JSON.parse(fs.readFileSync(inputPath, "utf8"));

if (apkPath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(apkPath));
  manifest.sha256 = hash.digest("hex");
}

const APK_HOST = "d1.streetleveltechlab.com";
if (!Number.isInteger(manifest.version_code) || manifest.version_code <= 0) {
  throw new Error("version_code must be a positive integer");
}
if (typeof manifest.apk_url !== "string" || new URL(manifest.apk_url).host !== APK_HOST) {
  throw new Error(`apk_url must be https on ${APK_HOST}`);
}
if (!/^[0-9a-f]{64}$/.test(manifest.sha256 ?? "")) {
  throw new Error("sha256 must be 64 lowercase hex chars (or pass --apk)");
}
const versionName =
  typeof manifest.version_name === "string" && manifest.version_name.trim()
    ? manifest.version_name
    : String(manifest.version_code);

// Canonical body — keep in sync with appUpdateCanonical (src/appUpdate.ts).
const canonical = [
  "stridebot-update-v1",
  String(manifest.version_code),
  versionName,
  manifest.apk_url,
  manifest.sha256,
  manifest.mandatory_below != null ? String(manifest.mandatory_below) : "",
  manifest.changelog ?? "",
].join("\n");

let keyHex = process.env.UPDATE_SIGNING_PRIVATE_KEY_HEX;
if (!keyHex) {
  const keyFile =
    process.env.UPDATE_SIGNING_KEY_FILE ?? path.join(os.homedir(), ".stridebot-update-signing.key");
  keyHex = fs.readFileSync(keyFile, "utf8").trim();
}
if (!/^[0-9a-f]{64}$/.test(keyHex)) {
  throw new Error("signing key must be 64 hex chars (32-byte Ed25519 seed)");
}

const signature = sign(new TextEncoder().encode(canonical), Buffer.from(keyHex, "hex"));
const signed = {
  version_code: manifest.version_code,
  version_name: versionName,
  apk_url: manifest.apk_url,
  sha256: manifest.sha256,
  ...(manifest.changelog ? { changelog: manifest.changelog } : {}),
  ...(manifest.mandatory_below != null ? { mandatory_below: manifest.mandatory_below } : {}),
  signature: Buffer.from(signature).toString("base64url"),
};
fs.writeFileSync(outputPath, JSON.stringify(signed, null, 2) + "\n");
console.log(`signed -> ${outputPath} (version_code=${signed.version_code})`);
