import js from "@eslint/js";
import tseslint from "typescript-eslint";

const genericPackages = [
  "packages/plain-yaml/**/*.{ts,js}",
  "packages/git-server/**/*.{ts,js}",
  "packages/publication/**/*.{ts,js}",
  "packages/auth/**/*.{ts,js}",
  "packages/live/**/*.{ts,js}",
];

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "node_modules/**",
      "coverage/**",
      "packages/musicociel/build/**",
    ],
  },
  js.configs.recommended,
  {
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        Buffer: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        fetch: "readonly",
        URL: "readonly",
      },
    },
  },
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        Buffer: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        fetch: "readonly",
        URL: "readonly",
        WebSocket: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["**/*.{ts,js}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: ["svelte", "@sveltejs/*", "$app/*"],
        },
      ],
    },
  },
  {
    files: [
      "packages/musicociel/src/core/**/*",
      "packages/musicociel/src/protocol/**/*",
      "packages/musicociel/src/client/**/*",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "node:*",
            "node:**",
            "@musicociel/git-server",
            "@musicociel/auth/server",
            "@musicociel/live/server",
            "svelte",
            "@sveltejs/*",
            "$app/*",
          ],
        },
      ],
    },
  },
  {
    files: genericPackages,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "@musicociel/chords",
            "@musicociel/chordpro",
            "@musicociel/format",
            "musicociel",
            "svelte",
            "@sveltejs/*",
            "$app/*",
          ],
        },
      ],
    },
  },
);
