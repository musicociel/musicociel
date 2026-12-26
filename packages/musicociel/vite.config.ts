import adapter from "@sveltejs/adapter-static";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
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
        fallback: "index.html",
        pages: "build/client",
        assets: "build/client",
        precompress: false,
      }),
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
