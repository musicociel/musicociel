import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";

const e2eDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(e2eDir, "../../..");
const cliPath = join(repoRoot, "packages/musicociel/bin/musicociel.js");
const songsPath = join(e2eDir, "fixtures/songs");

export interface E2EServer {
  readonly localUrl: string;
  readonly port: number;
  readonly url: string;
  readonly dataDir: string;
  readonly bootstrapSecret: string | undefined;
  output(): string;
  start(): Promise<void>;
  stop(): Promise<void>;
}

function hasRemoteInterface(url: string): boolean {
  const hostname = new URL(url).hostname.toLowerCase();
  return !["localhost", "::1", "127.0.0.1"].includes(hostname);
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  return new Promise((resolveExit) => child.once("exit", () => resolveExit()));
}

function createServer(
  tempDir: string,
  portIndex: number,
  withLibrary = true,
): E2EServer {
  const portBase = Number(process.env.MUSICOCIEL_E2E_PORT_BASE ?? 34000);
  if (!Number.isInteger(portBase) || portBase < 1024 || portBase > 64000)
    throw new Error("MUSICOCIEL_E2E_PORT_BASE must be an available TCP port");
  const port = portBase + portIndex;
  if (port > 65535)
    throw new Error("MUSICOCIEL_E2E_PORT_BASE leaves no room for E2E workers");
  const localUrl = `http://127.0.0.1:${port}`;
  const libraryPath = join(tempDir, "library");
  const dataPath = join(tempDir, "data");
  let advertisedUrl = localUrl;
  let bootstrapSecret: string | undefined;
  let output = "";
  let serverProcess: ChildProcess | undefined;

  return {
    localUrl,
    port,
    dataDir: dataPath,
    get url() {
      return advertisedUrl;
    },
    get bootstrapSecret() {
      return bootstrapSecret;
    },
    output: () => output,
    async start() {
      if (serverProcess) throw new Error("E2E server is already running");
      output = "";
      bootstrapSecret = undefined;
      const args = [
        cliPath,
        "--data",
        dataPath,
        "--host",
        "0.0.0.0",
        "--port",
        String(port),
      ];
      if (withLibrary) args.push("--lib", `e2e=${libraryPath}`);
      const child = spawn(process.execPath, args, {
        cwd: repoRoot,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      serverProcess = child;
      let startupError: Error | undefined;
      const append = (chunk: Buffer) => {
        output += chunk.toString();
        if (output.length > 65_536) output = output.slice(-65_536);
      };
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.once("error", (error) => {
        startupError = error;
      });

      await expect
        .poll(
          async () => {
            if (startupError) return "error";
            if (child.exitCode !== null) return "exit";
            try {
              return (await fetch(`${localUrl}/server.json`)).status;
            } catch {
              return 0;
            }
          },
          { timeout: 30_000, intervals: [100, 250, 500, 1000] },
        )
        .toBe(200);

      const response = await fetch(`${localUrl}/server.json`);
      const manifest = (await response.json()) as { urls?: string[] };
      advertisedUrl =
        manifest.urls?.find((candidate) => hasRemoteInterface(candidate)) ??
        localUrl;
      const bootstrapMatch = output.match(/Initial admin link: .*#s=([^\s]+)/);
      bootstrapSecret = bootstrapMatch?.[1];
    },
    async stop() {
      const child = serverProcess;
      if (!child) return;
      serverProcess = undefined;
      const exited = waitForExit(child);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        let timeout: NodeJS.Timeout | undefined;
        const stopped = await Promise.race([
          exited.then(() => true),
          new Promise<boolean>((resolveTimeout) => {
            timeout = setTimeout(() => resolveTimeout(false), 5_000);
          }),
        ]);
        if (timeout) clearTimeout(timeout);
        if (!stopped) {
          child.kill("SIGKILL");
          await exited;
        }
      } else {
        await exited;
      }
    },
  };
}

async function authenticateAdmin(page: Page, server: E2EServer): Promise<void> {
  const secret = server.bootstrapSecret;
  if (!secret) return;
  const registered = await page.request.post(
    `${server.localUrl}/api/auth/device`,
    { data: { name: "Guest" } },
  );
  expect(registered.status()).toBe(201);
  const { token } = (await registered.json()) as { token: string };
  const redeemed = await page.request.post(
    `${server.localUrl}/api/auth/links/redeem`,
    {
      headers: { Authorization: `Bearer ${token}` },
      data: { secret },
    },
  );
  expect(redeemed.status()).toBe(200);
  const origin = new URL(server.localUrl).origin;
  await page.addInitScript(
    ({
      targetOrigin,
      deviceToken,
    }: {
      targetOrigin: string;
      deviceToken: string;
    }) => {
      if (window.location.origin === targetOrigin)
        localStorage.setItem("musicociel.deviceToken", deviceToken);
    },
    { targetOrigin: origin, deviceToken: token },
  );
}

export const test = base.extend<{
  server: E2EServer;
  emptyServer: E2EServer;
}>({
  server: async ({ page }, use, testInfo) => {
    const tempDir = await mkdtemp(join(tmpdir(), "musicociel-e2e-"));
    const libraryPath = join(tempDir, "library");
    try {
      await cp(songsPath, libraryPath, { recursive: true });
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: "Musicociel E2E",
        GIT_AUTHOR_EMAIL: "e2e@musicociel.invalid",
        GIT_COMMITTER_NAME: "Musicociel E2E",
        GIT_COMMITTER_EMAIL: "e2e@musicociel.invalid",
      };
      execFileSync("git", ["init", "--quiet", "-b", "main"], {
        cwd: libraryPath,
        env: gitEnv,
        stdio: "pipe",
      });
      execFileSync("git", ["add", "--all"], {
        cwd: libraryPath,
        env: gitEnv,
        stdio: "pipe",
      });
      execFileSync("git", ["commit", "--quiet", "-m", "E2E fixture"], {
        cwd: libraryPath,
        env: gitEnv,
        stdio: "pipe",
      });

      const server = createServer(tempDir, testInfo.workerIndex * 2);
      try {
        await server.start();
        await authenticateAdmin(page, server);
        await use(server);
      } finally {
        await server.stop();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  },
  emptyServer: async ({ page }, use, testInfo) => {
    const tempDir = await mkdtemp(join(tmpdir(), "musicociel-empty-e2e-"));
    const server = createServer(tempDir, testInfo.workerIndex * 2 + 1, false);
    try {
      await server.start();
      await authenticateAdmin(page, server);
      await use(server);
    } finally {
      await server.stop();
      await rm(tempDir, { recursive: true, force: true });
    }
  },
});

export { expect };
