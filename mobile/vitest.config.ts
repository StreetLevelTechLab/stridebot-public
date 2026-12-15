import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// Node-environment unit tests for the pure logic (SSE transport,
// deep-link routing, command palette, persisted-state helpers) and
// the shared contract package. RN screens are covered by
// typecheck + `expo export` bundling, not jsdom rendering.
export default defineConfig({
  resolve: {
    alias: {
      "@stridebot/contract": path.resolve(rootDir, "../packages/contract/src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "../packages/contract/src/**/*.test.ts"],
  },
});
