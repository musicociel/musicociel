import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

const EXECUTABLE_SCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
]);

export function inlineScriptContents(html: string): string[] {
  const contents: string[] = [];
  for (const match of html.matchAll(
    /<script((?:\s[^>]*)?)>([\s\S]*?)<\/script(?:\s[^>]*)?>/giu,
  )) {
    const attributes = match[1] ?? "";
    if (/\bsrc\s*=/iu.test(attributes)) continue;
    const type = /type\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/iu.exec(attributes);
    const typeValue = (type?.[1] ?? type?.[2] ?? type?.[3] ?? "").toLowerCase();
    if (!EXECUTABLE_SCRIPT_TYPES.has(typeValue)) continue;
    contents.push(match[2] ?? "");
  }
  return contents;
}

export function scriptHash(content: string): string {
  return `'sha256-${createHash("sha256").update(content, "utf8").digest("base64")}'`;
}

// A host[:port] value is only usable as a CSP host source when it contains
// nothing but the expected characters.
export function validHostSource(host: string | undefined): string | undefined {
  if (
    host &&
    (/^[\w.-]+(:\d+)?$/u.test(host) || /^\[[0-9a-fA-F:]+\](:\d+)?$/u.test(host))
  )
    return host;
  return undefined;
}

// Inline scripts are allowlisted by hash; external scripts are limited to the
// build asset directories of the serving host. 'strict-dynamic' is not
// viable: Chromium does not propagate its trust to import()-loaded module
// graphs. The host sources cannot be abused with user-controlled files:
// library content is never served under /_app/ or /auth/assets/, and nosniff
// additionally forbids executing anything not served as JavaScript.
export function contentSecurityPolicy(
  scriptHashes: string[],
  hostSource: string | undefined,
): string {
  // Directives whose assets live in known directories are restricted to the
  // serving host plus path; 'self' is the fallback when no usable host is
  // known. 'wasm-unsafe-eval' allows the WebAssembly audio decoders without
  // allowing JavaScript eval.
  const hostPaths = (paths: string[]): string[] =>
    hostSource ? paths.map((path) => `${hostSource}${path}`) : ["'self'"];
  const assetDirs = hostPaths(["/_app/", "/auth/assets/"]);
  const scriptSrc = [...assetDirs, "'wasm-unsafe-eval'", ...scriptHashes].join(
    " ",
  );
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    `style-src ${assetDirs.join(" ")} 'unsafe-inline'`,
    "img-src 'self' data: blob:",
    `font-src ${assetDirs.join(" ")}`,
    "media-src 'self' blob:",
    "connect-src 'self'",
    `worker-src ${hostPaths(["/_app/", "/service-worker.js"]).join(" ")}`,
    `manifest-src ${hostPaths(["/manifest.webmanifest"]).join(" ")}`,
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function applySecurityHeaders(res: ServerResponse, csp: string): void {
  res.setHeader("Content-Security-Policy", csp);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), geolocation=(), microphone=(self), payment=(), usb=()",
  );
}
