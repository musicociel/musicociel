import adapter from "@sveltejs/adapter-static";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { musicocielViteDefines } from "./scripts/build-info.mjs";

const staticAdapter = adapter({
  pages: "build/client",
  assets: "build/client",
  precompress: false,
});

// SvelteKit's hash-router fallback shell emits root-absolute /_app URLs despite paths.relative.
const relativeHashAssetsAdapter = {
  ...staticAdapter,
  async adapt(builder: Parameters<typeof staticAdapter.adapt>[0]) {
    await staticAdapter.adapt(builder);
    const indexPath = resolve("build/client/index.html");
    const html = await readFile(indexPath, "utf8");
    const relativeHtml = html
      .replaceAll('"/_app/', '"./_app/')
      .replaceAll("'/_app/", "'./_app/")
      .replaceAll('"/service-worker.js"', '"./service-worker.js"')
      .replaceAll("'/service-worker.js'", "'./service-worker.js'");
    await writeFile(indexPath, relativeHtml);
  },
};

export default defineConfig({
  define: musicocielViteDefines(),
  plugins: [
    paraglideVitePlugin({
      project: "../../project.inlang",
      outdir: "./src/client/lib/paraglide",
      strategy: ["localStorage", "preferredLanguage", "baseLocale"],
      emitTsDeclarations: true,
    }),
    tailwindcss(),
    sveltekit({
      adapter: relativeHashAssetsAdapter,
      router: { type: "hash" },
      paths: { relative: true },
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
