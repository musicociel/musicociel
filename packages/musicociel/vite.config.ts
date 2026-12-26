import adapter from "@sveltejs/adapter-static";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const isStaticBuild = process.env.MUSICOCIEL_STATIC === "1";

export default defineConfig({
  define: {
    __MUSICOCIEL_HASH_ROUTING__: JSON.stringify(isStaticBuild),
  },
  plugins: [
    paraglideVitePlugin({
      project: "../../project.inlang",
      outdir: "./src/client/lib/paraglide",
      strategy: ["localStorage", "preferredLanguage", "baseLocale"],
      emitTsDeclarations: true,
    }),
    tailwindcss(),
    sveltekit({
      adapter: adapter({
        ...(isStaticBuild ? {} : { fallback: "index.html" }),
        pages: isStaticBuild ? "build/static" : "build/client",
        assets: isStaticBuild ? "build/static" : "build/client",
        precompress: false,
      }),
      ...(isStaticBuild
        ? {
            router: { type: "hash" as const },
            paths: { relative: true },
          }
        : {}),
      version: { pollInterval: 60_000 },
      preprocess: vitePreprocess(),
      files: {
        src: "src/client",
        appTemplate: "src/client/app.html",
        assets: "src/client/static",
        routes: "src/client/routes",
        serviceWorker: "src/client/service-worker.ts",
      },
    }),
  ],
});
