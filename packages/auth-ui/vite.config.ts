import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [svelte(), tailwindcss()],
  build: {
    outDir: "dist/browser",
    emptyOutDir: true,
    rollupOptions: {
      input: "src/browser/main.ts",
      output: {
        entryFileNames: "auth-ui.js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: (asset) =>
          asset.names?.some((name) => name.endsWith(".css"))
            ? "auth-ui.css"
            : "assets/[name]-[hash][extname]",
      },
    },
  },
});
