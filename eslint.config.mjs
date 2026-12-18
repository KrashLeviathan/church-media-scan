// ESLint for the web app, the functions, the e2e tests and the scripts: `npm run lint`.
//
// typescript-eslint parses with the `typescript` package's JavaScript API, which TypeScript 7 no longer
// ships, so the root devDependencies pin TypeScript 6.0 for the linter alone. The web app and the
// functions still type-check and build with their own TypeScript 7 (web/ and functions/ node_modules).
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import security from "eslint-plugin-security";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/", "**/dist/", "functions/lib/", "test-results/", "playwright-report/", "infra/"] },

  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/no-unused-expressions": ["error", { allowShortCircuit: true, allowTernary: true }],
      eqeqeq: ["error", "smart"],
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
    },
  },

  // The web app: browser code, React.
  {
    files: ["web/**/*.{ts,tsx,js}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs["recommended-latest"].rules,
      "react-hooks/exhaustive-deps": "error",
      // The app's effects deliberately reset a loading or error state when an input changes (the
      // signed-in person, the report period) before fetching; that's what this rule objects to.
      "react-hooks/set-state-in-effect": "off",
    },
  },

  // The functions: server code that handles untrusted requests.
  {
    files: ["functions/**/*.ts"],
    languageOptions: { globals: globals.node },
    plugins: { security },
    rules: {
      "security/detect-buffer-noassert": "error",
      "security/detect-child-process": "error",
      "security/detect-eval-with-expression": "error",
      "security/detect-new-buffer": "error",
      "security/detect-non-literal-regexp": "error",
      "security/detect-non-literal-require": "error",
      "security/detect-pseudoRandomBytes": "error",
      "security/detect-unsafe-regex": "error",
      "security/detect-bidi-characters": "error",
    },
  },

  // Tests, Playwright and Node scripts.
  {
    files: ["e2e/**/*.ts", "scripts/**/*.{js,mjs}", "*.{ts,mjs}", "functions/*.mjs", "**/*.test.{ts,tsx}", "functions/test/**/*.ts"],
    languageOptions: { globals: globals.node },
  },
  {
    // The model benchmark: Node scripts that read raw provider responses.
    files: ["bench/**/*.ts"],
    languageOptions: { globals: globals.node },
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // Tests poke at loosely typed responses.
    files: ["e2e/**/*.ts", "**/*.test.{ts,tsx}", "functions/test/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off", "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
