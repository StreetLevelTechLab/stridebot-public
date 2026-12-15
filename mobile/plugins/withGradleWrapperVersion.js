// Pin the generated Gradle wrapper to a patched release.
//
// This project uses continuous native generation (no committed
// android/ dir), so the wrapper version comes from the Expo
// prebuild template — currently gradle-9.4.1, which EAS flags
// under GHSA-586q-8676-p43g (precompiled script plugins in
// buildSrc / kotlin-dsl included builds). The advisory's
// fixed releases are 8.14.9 (Gradle 8 line) and 9.9.4 (Gradle
// 9 line); this template's AGP is 9.2.1 (see
// @react-native/gradle-plugin's version catalog), which
// requires Gradle 9 — pin the 9.x fix. (8.14.9 fails AGP 9's
// minimum-Gradle check; verified by two failed cloud builds.)
//
// Also raises the daemon Metaspace cap (512m -> 1024m) in the
// generated gradle.properties: a long-lived local daemon running
// this build repeatedly exhausted 512m ("Daemon will expire after
// running out of JVM Metaspace") and died mid-assembleRelease.
// Headroom costs nothing on a fresh cloud daemon.
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("@expo/config-plugins");

const GRADLE_VERSION = "9.9.4";

function withGradleWrapperVersion(config) {
  return withDangerousMod(config, ["android", async (cfg) => {
    const file = path.join(cfg.modRequest.platformProjectRoot, "gradle/wrapper/gradle-wrapper.properties");
    const txt = fs.readFileSync(file, "utf8");
    const next = txt.replace(
      /distributionUrl=.*/,
      `distributionUrl=https\\://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip`,
    );
    if (next !== txt) fs.writeFileSync(file, next);
    const propsFile = path.join(cfg.modRequest.platformProjectRoot, "gradle.properties");
    if (fs.existsSync(propsFile)) {
      const props = fs.readFileSync(propsFile, "utf8");
      const bumped = props.replace(
        /(org\.gradle\.jvmargs=[^\n]*MaxMetaspaceSize=)\d+m/,
        "$11024m",
      );
      if (bumped !== props) fs.writeFileSync(propsFile, bumped);
    }
    return cfg;
  }]);
}

module.exports = withGradleWrapperVersion;
