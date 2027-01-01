import js from "@eslint/js";
import svelte from "eslint-plugin-svelte";
import tseslint from "typescript-eslint";

const genericPackages = [
  "packages/plain-yaml/**/*.{ts,js}",
  "packages/git-server/**/*.{ts,js}",
  "packages/git-lfs/**/*.{ts,js}",
  "packages/publication/**/*.{ts,js}",
  "packages/repository/**/*.{ts,js}",
  "packages/auth/**/*.{ts,js}",
  "packages/live/**/*.{ts,js}",
];

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "packages/musicociel/lib/**",
      "node_modules/**",
      "coverage/**",
      "**/.svelte-kit/**",
      "packages/musicociel/src/client/lib/paraglide/**",
      "packages/musicociel/src/protocol/schema-validators.generated.ts",
      "packages/musicociel/build/**",
      "playwright-report/**",
      "test-results/**",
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
        URLSearchParams: "readonly",
        Response: "readonly",
        Headers: "readonly",
        Request: "readonly",
        TextDecoder: "readonly",
        TextEncoder: "readonly",
        localStorage: "readonly",
        navigator: "readonly",
        document: "readonly",
        window: "readonly",
        location: "readonly",
        crypto: "readonly",
        BroadcastChannel: "readonly",
        caches: "readonly",
        self: "readonly",
        indexedDB: "readonly",
        IDBRequest: "readonly",
        IDBDatabase: "readonly",
        Event: "readonly",
        KeyboardEvent: "readonly",
        MouseEvent: "readonly",
        HTMLInputElement: "readonly",
        HTMLTextAreaElement: "readonly",
        HTMLSelectElement: "readonly",
        HTMLDetailsElement: "readonly",
        HTMLElement: "readonly",
        WebSocket: "readonly",
        Element: "readonly",
        HTMLDivElement: "readonly",
        HTMLCanvasElement: "readonly",
        PointerEvent: "readonly",
        Blob: "readonly",
        FileList: "readonly",
        MediaRecorder: "readonly",
        requestAnimationFrame: "readonly",
        $state: "readonly",
        $derived: "readonly",
      },
    },
  },
  ...tseslint.configs.recommended,
  ...svelte.configs["flat/recommended"],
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
    files: ["**/*.svelte"],
    languageOptions: {
      parserOptions: { parser: tseslint.parser },
    },
    rules: {
      "svelte/no-navigation-without-resolve": "error",
    },
  },
  {
    files: ["**/*.svelte.ts"],
    languageOptions: {
      parser: tseslint.parser,
    },
  },
  {
    files: [
      "packages/*/src/client/**/*.{ts,js,svelte}",
      "packages/auth-ui/src/browser/**/*.{ts,js,svelte}",
      "packages/ui/src/**/*.{ts,js,svelte}",
    ],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "crypto",
          property: "randomUUID",
          message:
            "Unavailable outside secure contexts (http on a LAN IP); use a fallback.",
        },
        {
          object: "crypto",
          property: "subtle",
          message:
            "Unavailable outside secure contexts (http on a LAN IP); use a fallback.",
        },
        {
          property: "toLocaleString",
          message: "Use formatDateTime from the client date helpers.",
        },
        {
          property: "toLocaleDateString",
          message: "Use formatDate from the client date helpers.",
        },
        {
          property: "toLocaleTimeString",
          message: "Use formatDateTime from the client date helpers.",
        },
      ],
    },
  },
  {
    files: [
      "packages/musicociel/src/core/**/*.{ts,js}",
      "packages/musicociel/src/protocol/**/*.{ts,js}",
      "packages/musicociel/src/client/lib/**/*.{ts,js}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "node:*",
            "node:**",
            "@musicociel/git-server",
            "@musicociel/git-lfs/server",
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
    files: ["packages/ui/**/*.{ts,js,svelte}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            "@musicociel/auth",
            "@musicociel/auth/*",
            "@musicociel/chords",
            "@musicociel/chordpro",
            "@musicociel/format",
            "musicociel",
            "@sveltejs/*",
            "$app/*",
          ],
        },
      ],
    },
  },
  {
    files: ["packages/auth-ui/src/**/*.{ts,js,svelte}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: ["musicociel", "musicociel/*", "@sveltejs/*", "$app/*"],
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
            "@musicociel/abc",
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
