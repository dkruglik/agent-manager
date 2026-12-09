// ESLint for the web package. Kept to the recommended sets: correctness rules
// for TypeScript and React hooks, without type-aware rules (the typecheck
// already runs through `npm run typecheck`).
//
// src/ is browser TypeScript. test/ holds Node test files (.mjs) that also use
// DOM APIs through their helpers, so they get both global sets.
import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

// eslint-plugin-react-hooks 7 adds rules that check a component against the
// React Compiler's model (no ref access or setState-in-effect during render, no
// mutation of values after they are used, and so on). This app is React 18
// without the compiler, and the flagged patterns are deliberate: refs synced
// during render so timers and listeners read the latest value, state set from
// effects on the app's own refresh clocks. Rewriting them changes when values
// become visible, which its refresh and return tests are sensitive to. They
// stay visible as warnings (a count to burn down, not a gate) until the app
// adopts the compiler; the classic rules-of-hooks stays an error.
const COMPILER_MODEL_RULES = [
  "refs",
  "set-state-in-effect",
  "immutability",
  "preserve-manual-memoization",
  "purity",
  "static-components",
  "globals",
];

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    languageOptions: { globals: globals.browser },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...Object.fromEntries(COMPILER_MODEL_RULES.map((rule) => [`react-hooks/${rule}`, "warn"])),
    },
  },
  {
    rules: {
      // A leading underscore marks a deliberately unused binding; rest siblings
      // are how an object is copied without some keys.
      "@typescript-eslint/no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
        ignoreRestSiblings: true,
      }],
    },
  },
  {
    files: ["test/**/*.{mjs,js,ts,tsx}"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // The page bundle this test builds defines window.t and window.rerender, and
    // the test calls them inside frame.evaluate(), where they are globals.
    files: ["test/edgeParams.test.mjs"],
    languageOptions: { globals: { t: "readonly", rerender: "readonly" } },
  },
  {
    // Asserts on terminal escape sequences, so ESC (\x1b) is the subject.
    files: ["test/mobileTerminalAltScroll.test.mjs"],
    rules: { "no-control-regex": "off" },
  },
);
