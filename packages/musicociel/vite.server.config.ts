import { builtinModules } from "node:module";
import { copyFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { musicocielSchemaAssetsPlugin } from "./scripts/generate-config-schemas.mjs";

const packageDirectory = dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(
  readFileSync(resolve(packageDirectory, "package.json"), "utf8"),
) as { dependencies: Record<string, string> };
const dependencyNames = Object.keys(packageJson.dependencies);
const nodeBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((module) => `node:${module}`),
]);

const copyAuthUiAssets = {
  name: "copy-auth-ui-assets",
  async closeBundle() {
    const target = resolve(packageDirectory, "lib/auth-ui");
    await mkdir(target, { recursive: true });
    const source = resolve(packageDirectory, "../auth-ui/dist/browser");
    const messagesTarget = resolve(packageDirectory, "lib/messages");
    await mkdir(messagesTarget, { recursive: true });
    await Promise.all([
      ...["auth-ui.js", "auth-ui.css"].map((name) =>
        copyFile(resolve(source, name), resolve(target, name)),
      ),
      ...["en.json", "fr.json"].map((name) =>
        copyFile(
          resolve(packageDirectory, "../../messages", name),
          resolve(messagesTarget, name),
        ),
      ),
    ]);
  },
};

export default defineConfig({
  plugins: [copyAuthUiAssets, musicocielSchemaAssetsPlugin()],
  ssr: {
    target: "node",
    noExternal: [/^@musicociel\//u],
  },
  build: {
    target: "node26",
    ssr: true,
    ssrEmitAssets: true,
    outDir: resolve(packageDirectory, "lib"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(packageDirectory, "src/index.ts"),
        server: resolve(packageDirectory, "src/server/start.ts"),
      },
      external: (id) =>
        nodeBuiltins.has(id) ||
        id.startsWith("node:") ||
        dependencyNames.some(
          (dependency) => id === dependency || id.startsWith(`${dependency}/`),
        ),
      output: {
        format: "es",
        entryFileNames: "[name].js",
      },
    },
  },
});
