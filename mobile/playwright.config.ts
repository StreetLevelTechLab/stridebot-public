import { defineConfig } from "@playwright/test";

// Runtime verification for the Expo web export against a real local
// backend (scripts/phase5_smoke_server.py in the StrideBot repo).
// Manual/CI-optional: requires the smoke backend + exported bundle
// (see mobile/README.md). Not part of the default mobile CI job.
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  workers: 1,
  use: {
    baseURL: process.env.MOBILE_WEB_URL || "http://127.0.0.1:4173",
    trace: "retain-on-failure",
  },
});
