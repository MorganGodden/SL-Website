/* eslint-env node */

// The shareable configs below resolve their plugins relative to themselves
// rather than to this file, which plain ESLint 8 cannot do. The patch teaches
// it to, and must run before they are required.
require("@rushstack/eslint-patch/modern-module-resolution");

module.exports = {
  root: true,
  // The PrimeVue Tailwind presets, vendored verbatim and replaced wholesale on
  // upgrade. Linting them only reports upstream's style as this project's
  // problem, and fixing them would be undone by the next copy.
  ignorePatterns: ["src/presets/**"],
  extends: [
    "eslint:recommended",
    "plugin:vue/vue3-recommended",
    "@vue/eslint-config-typescript",
    // Last, so everything Prettier already decides is switched off here rather
    // than argued over twice. Formatting is `npm run format`'s job.
    "@vue/eslint-config-prettier/skip-formatting",
  ],
  parserOptions: {
    ecmaVersion: "latest",
  },
  rules: {
    // A leading underscore means "deliberately unused", which this codebase
    // leans on for callback parameters it has to accept but has no use for.
    "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
  },
  overrides: [
    {
      // Build tooling and config files run in Node, not in the browser.
      files: ["*.config.{js,cjs,ts}", "scripts/**/*.{js,mjs}", ".eslintrc.cjs"],
      env: { node: true },
    },
    {
      files: ["src/**/*.{ts,vue}"],
      env: { browser: true },
    },
    {
      files: ["src/**/*.worker.ts"],
      env: { browser: true, worker: true },
    },
    {
      files: ["src/**/__tests__/**/*.ts"],
      env: { browser: true, node: true },
    },
  ],
};
