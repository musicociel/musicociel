import { builtinModules } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const packageDirectory = dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(
  readFileSync(resolve(packageDirectory, "package.json"), "utf8"),
) as { dependencies: Record<string, string> };
const dependencyNames = Object.keys(packageJson.dependencies);
const nodeBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((module) => `node:${module}`),
]);

export default defineConfig({
  ssr: {
    target: "node",
    noExternal: [/^@musicociel\//u],
  },
  build: {
    target: "node26",
    ssr: true,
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
