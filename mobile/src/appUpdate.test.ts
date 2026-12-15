// App-update manifest parsing + signature verification + prompt
// decision (pure logic; the prompt UI itself is exercised by
// runtime smoke on a preview build).

import { hashes, keygen, sign } from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import {
  appUpdateCanonical,
  base64ToBytes,
  parseAppUpdateManifest,
  parseEmbeddedAppConfig,
  shouldShowAppUpdate,
  utf8Bytes,
  verifyAppUpdateManifest,
  type AppUpdateManifest,
} from "./appUpdate";

hashes.sha512 = sha512;

const SHA = "a".repeat(64);
const PINNED = "https://d1.streetleveltechlab.com/StrideBot.apk";

const base: AppUpdateManifest = {
  version_code: 7,
  version_name: "0.2.0",
  apk_url: PINNED,
  sha256: SHA,
  signature: "test-signature",
};

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

describe("parseAppUpdateManifest", () => {
  it("accepts a well-formed manifest", () => {
    expect(
      parseAppUpdateManifest({
        version_code: 7,
        version_name: "0.2.0",
        apk_url: PINNED,
        sha256: SHA,
        signature: "sig-1",
        changelog: "Faster chat",
        mandatory_below: 5,
      }),
    ).toEqual({
      version_code: 7,
      version_name: "0.2.0",
      apk_url: PINNED,
      sha256: SHA,
      signature: "sig-1",
      changelog: "Faster chat",
      mandatory_below: 5,
    });
  });

  it("defaults version_name to the code and drops absent optionals", () => {
    expect(parseAppUpdateManifest({ version_code: 3, apk_url: PINNED, sha256: SHA, signature: "s" })).toEqual({
      version_code: 3,
      version_name: "3",
      apk_url: PINNED,
      sha256: SHA,
      signature: "s",
      changelog: undefined,
      mandatory_below: undefined,
    });
  });

  it("rejects junk: non-objects, bad codes, non-https or unpinned-host URLs", () => {
    for (const bad of [
      null,
      undefined,
      "7",
      [],
      {},
      { version_code: "7", apk_url: PINNED, sha256: SHA, signature: "s" },
      { version_code: 0, apk_url: PINNED, sha256: SHA, signature: "s" },
      { version_code: -1, apk_url: PINNED, sha256: SHA, signature: "s" },
      { version_code: Number.NaN, apk_url: PINNED, sha256: SHA, signature: "s" },
      { version_code: 7.5, apk_url: PINNED, sha256: SHA, signature: "s" },
      { version_code: 7, sha256: SHA, signature: "s" },
      { version_code: 7, apk_url: "http://d1.streetleveltechlab.com/StrideBot.apk", sha256: SHA, signature: "s" },
      { version_code: 7, apk_url: "https://evil.example.com/StrideBot.apk", sha256: SHA, signature: "s" },
      { version_code: 7, apk_url: "https://d1.streetleveltechlab.com.evil.com/x.apk", sha256: SHA, signature: "s" },
      { version_code: 7, apk_url: 42, sha256: SHA, signature: "s" },
    ]) {
      expect(parseAppUpdateManifest(bad)).toBeNull();
    }
  });

  it("rejects missing/malformed sha256 and signature (fail closed, F4)", () => {
    for (const bad of [
      { version_code: 7, apk_url: PINNED, signature: "s" },
      { version_code: 7, apk_url: PINNED, sha256: "xyz", signature: "s" },
      { version_code: 7, apk_url: PINNED, sha256: "A".repeat(64), signature: "s" },
      { version_code: 7, apk_url: PINNED, sha256: SHA },
      { version_code: 7, apk_url: PINNED, sha256: SHA, signature: "   " },
      { version_code: 7, apk_url: PINNED, sha256: SHA, signature: 42 },
    ]) {
      expect(parseAppUpdateManifest(bad)).toBeNull();
    }
  });
});

describe("appUpdateCanonical + verifyAppUpdateManifest", () => {
  it("canonical body is the pinned newline-joined form", () => {
    expect(appUpdateCanonical(base)).toBe(
      ["stridebot-update-v1", "7", "0.2.0", PINNED, SHA, "", ""].join("\n"),
    );
    expect(appUpdateCanonical({ ...base, mandatory_below: 5, changelog: "Hi ₦" })).toBe(
      ["stridebot-update-v1", "7", "0.2.0", PINNED, SHA, "5", "Hi ₦"].join("\n"),
    );
  });

  it("verifies a correctly signed manifest and rejects tampering", () => {
    const { secretKey, publicKey } = keygen();
    const pubHex = Buffer.from(publicKey).toString("hex");
    const signed: AppUpdateManifest = {
      ...base,
      signature: b64url(sign(utf8Bytes(appUpdateCanonical(base)), secretKey)),
    };
    expect(verifyAppUpdateManifest(signed, pubHex)).toBe(true);
    // Any field change breaks the signature.
    expect(verifyAppUpdateManifest({ ...signed, changelog: "tampered" }, pubHex)).toBe(false);
    // The production pinned key must reject a test-key signature.
    expect(verifyAppUpdateManifest(signed)).toBe(false);
    expect(verifyAppUpdateManifest({ ...signed, version_code: 8 }, pubHex)).toBe(false);
    expect(verifyAppUpdateManifest({ ...signed, apk_url: "https://d1.streetleveltechlab.com/other.apk" }, pubHex)).toBe(false);
    // Garbage signatures fail closed, never throw.
    expect(verifyAppUpdateManifest({ ...signed, signature: "!!!" }, pubHex)).toBe(false);
    expect(verifyAppUpdateManifest({ ...signed, signature: "" }, pubHex)).toBe(false);
  });
});

describe("base64ToBytes", () => {
  it("decodes padded, unpadded and url-safe-adjacent inputs", () => {
    expect(Array.from(base64ToBytes("aGVsbG8="))).toEqual([104, 101, 108, 108, 111]);
    expect(Array.from(base64ToBytes("aGVsbG8"))).toEqual([104, 101, 108, 108, 111]);
    expect(Array.from(base64ToBytes(""))).toEqual([]);
    expect(() => base64ToBytes("aGVs*bG8=")).not.toThrow(); // invalid chars stripped
  });

  it("utf8Bytes matches TextEncoder incl. non-ASCII", () => {
    const s = "release ₦ € ✓";
    expect(Array.from(utf8Bytes(s))).toEqual(Array.from(new TextEncoder().encode(s)));
  });
});

describe("shouldShowAppUpdate", () => {
  it("prompts only for strictly newer builds", () => {
    expect(shouldShowAppUpdate(base, 6, null)).toBe(true);
    expect(shouldShowAppUpdate(base, 7, null)).toBe(false);
    expect(shouldShowAppUpdate(base, 8, null)).toBe(false);
  });

  it("respects per-version dismissal", () => {
    expect(shouldShowAppUpdate(base, 6, 7)).toBe(false);
    expect(shouldShowAppUpdate(base, 6, 6)).toBe(true);
    expect(shouldShowAppUpdate({ ...base, version_code: 8 }, 6, 7)).toBe(true);
  });

  it("mandatory floor overrides dismissal, boundary inclusive", () => {
    const m = { ...base, mandatory_below: 6 };
    expect(shouldShowAppUpdate(m, 5, 7)).toBe(true); // below floor: always prompt
    expect(shouldShowAppUpdate(m, 6, 7)).toBe(false); // at floor: dismissal applies
    expect(shouldShowAppUpdate(m, 6, null)).toBe(true);
  });
});

describe("parseEmbeddedAppConfig", () => {
  it("reads versionCode + version from embedded config object", () => {
    expect(parseEmbeddedAppConfig({ version: "0.1.0", android: { versionCode: 2 } })).toEqual({
      versionCode: 2,
      versionName: "0.1.0",
    });
  });

  it("parses the JSON-string form (ExponentConstants asset) and numeric-string codes", () => {
    expect(parseEmbeddedAppConfig(JSON.stringify({ version: "0.1.0", android: { versionCode: "1" } }))).toEqual({
      versionCode: 1,
      versionName: "0.1.0",
    });
  });

  it("returns null for missing/garbage config", () => {
    expect(parseEmbeddedAppConfig(null)).toBeNull();
    expect(parseEmbeddedAppConfig("not json")).toBeNull();
    expect(parseEmbeddedAppConfig({ android: {} })).toBeNull();
    expect(parseEmbeddedAppConfig({ android: { versionCode: 0 } })).toBeNull();
    expect(parseEmbeddedAppConfig({ android: { versionCode: "x" } })).toBeNull();
  });
});
