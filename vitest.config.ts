import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { defineConfig } from "vitest/config";
import { musicocielViteDefines } from "./packages/musicociel/scripts/build-info.mjs";

export default defineConfig({
  define: musicocielViteDefines(),
  plugins: [
    paraglideVitePlugin({
      project: "./project.inlang",
      outdir: "./packages/musicociel/src/client/lib/paraglide",
      strategy: ["localStorage", "preferredLanguage", "baseLocale"],
      emitTsDeclarations: true,
    }),
  ],
  test: {
    include: ["packages/**/test/**/*.test.ts"],
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
