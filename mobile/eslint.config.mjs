// ESLint flat config (Tier 2): Expo's recommended RN/TS rules.
//
// Adoption is warn-first for patterns this codebase uses on purpose
// (see the perf passes in git history): the app is built on manual
// memoization + ref mirrors, not React Compiler, so the compiler
// rules below are warnings (tracked debt), not errors. Genuine
// hazards (rules-of-hooks, unused vars, unescaped entities) stay
// errors. Test files import after vi.mock() by design (mocks must
// register first), so import/first is off there.
import expoConfig from "eslint-config-expo/flat.js";

export default [
  ...expoConfig,
  {
    rules: {
      "react-hooks/refs": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/set-state-in-effect": "warn",
    },
  },
  {
    files: ["**/*.test.{ts,tsx}"],
    rules: {
      "import/first": "off",
    },
  },
];
