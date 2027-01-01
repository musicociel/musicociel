import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  inlineScriptContents,
  scriptHash,
  validHostSource,
} from "../src/server/security-headers.js";
import { startServer, type RunningServer } from "../src/server/start.js";

const directories: string[] = [];
const runningServers: RunningServer[] = [];

async function startTestServer(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "musicociel-security-"));
  directories.push(dataDir);
  const server = await startServer({
    dataDir,
    port: 0,
    host: "127.0.0.1",
  });
  runningServers.push(server);
  return `http://127.0.0.1:${server.port}`;
}

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.close()));
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("inlineScriptContents", () => {
  it("extracts inline executable scripts only", () => {
    const html = [
      '<script type="module">import "./x.js"</script>',
      "<script>inline()</script>",
      '<script src="/external.js"></script>',
      '<script type="application/json">{"a":1}</script>',
    ].join("\n");
    expect(inlineScriptContents(html)).toEqual(['import "./x.js"', "inline()"]);
  });

  it("ignores non-script tags and handles empty html", () => {
    expect(inlineScriptContents("")).toEqual([]);
    expect(inlineScriptContents("<p>hello</p>")).toEqual([]);
  });
});

describe("contentSecurityPolicy", () => {
  it("restricts script-src to host asset paths plus hashes", () => {
    const hash = scriptHash("x");
    const csp = contentSecurityPolicy([hash], "music.example.com:8443");
    const scriptSrc = csp
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("script-src"));
    expect(scriptSrc).toContain("music.example.com:8443/_app/");
    expect(scriptSrc).toContain("music.example.com:8443/auth/assets/");
    expect(scriptSrc).toContain("'wasm-unsafe-eval'");
    expect(scriptSrc).toContain(hash);
    expect(scriptSrc).not.toContain("'self'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("*");
  });

  it("falls back to 'self' without a usable host", () => {
    expect(contentSecurityPolicy([], undefined)).toContain("script-src 'self'");
    expect(validHostSource("example.com:8080")).toBe("example.com:8080");
    expect(validHostSource("[::1]:8080")).toBe("[::1]:8080");
    expect(validHostSource("evil host")).toBeUndefined();
    expect(validHostSource(undefined)).toBeUndefined();
  });
});

describe("security headers", () => {
  it("sets CSP and hardening headers on API and static responses", async () => {
    const base = await startTestServer();
    for (const path of ["/api/config", "/index.html", "/favicon.svg"]) {
      const res = await fetch(`${base}${path}`);
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      const { host } = new URL(base);
      expect(csp).toContain(`script-src ${host}/_app/ ${host}/auth/assets/`);
      expect(csp).not.toContain("script-src 'self'");
      expect(csp).toContain(`style-src ${host}/_app/ ${host}/auth/assets/`);
      expect(csp).toContain(`font-src ${host}/_app/ ${host}/auth/assets/`);
      expect(csp).toContain(
        `worker-src ${host}/_app/ ${host}/service-worker.js`,
      );
      expect(csp).toContain(`manifest-src ${host}/manifest.webmanifest`);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("referrer-policy")).toBe("same-origin");
      expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(res.headers.get("permissions-policy")).toContain(
        "microphone=(self)",
      );
    }
  });

  it("covers every inline script of the app shell with a hash", async () => {
    const base = await startTestServer();
    const res = await fetch(`${base}/index.html`);
    const html = await res.text();
    const csp = res.headers.get("content-security-policy") ?? "";
    const scripts = inlineScriptContents(html);
    expect(scripts.length).toBeGreaterThan(0);
    for (const content of scripts) {
      expect(csp).toContain(scriptHash(content));
    }
  });

  it("covers every inline script of the auth pages with a hash", async () => {
    const base = await startTestServer();
    const res = await fetch(`${base}/auth/login`);
    const html = await res.text();
    const csp = res.headers.get("content-security-policy") ?? "";
    const scripts = inlineScriptContents(html);
    expect(scripts.length).toBeGreaterThan(0);
    for (const content of scripts) {
      expect(csp).toContain(scriptHash(content));
    }
  });
});
