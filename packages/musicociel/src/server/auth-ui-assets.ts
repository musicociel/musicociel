import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface AuthUiAssetBundle {
  js: string;
  css: string;
}

let cached: AuthUiAssetBundle | undefined;

function readAsset(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function readPackagedAsset(name: string): string | undefined {
  return readAsset(
    fileURLToPath(new URL(`./auth-ui/${name}`, import.meta.url)),
  );
}

function readWorkspaceAsset(name: string): string {
  const path = fileURLToPath(
    new URL(`../../../auth-ui/dist/browser/${name}`, import.meta.url),
  );
  const content = readAsset(path);
  if (content === undefined) {
    throw new Error(`Missing built auth-ui asset ${name}`);
  }
  return content;
}

export function authUiAssets(): AuthUiAssetBundle {
  if (cached) return cached;
  cached = {
    js: readPackagedAsset("auth-ui.js") ?? readWorkspaceAsset("auth-ui.js"),
    css: readPackagedAsset("auth-ui.css") ?? readWorkspaceAsset("auth-ui.css"),
  };
  return cached;
}
