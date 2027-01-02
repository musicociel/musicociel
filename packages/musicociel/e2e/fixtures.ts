import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type BrowserContext } from "@playwright/test";
import { parse as parseYaml } from "@musicociel/plain-yaml";
import { SMTPServer } from "smtp-server";
import { automaticLibrarySyncStorageKey } from "../src/client/lib/library-sync.js";

const e2eDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(e2eDir, "../../..");
const cliPath = join(repoRoot, "packages/musicociel/bin/musicociel.js");
const songsPath = join(e2eDir, "fixtures/songs");

export interface E2EServer {
  readonly localUrl: string;
  readonly port: number;
  readonly url: string;
  readonly dataDir: string;
  output(): string;
  bootstrapUrl(): string | undefined;
  authenticateContext(context: BrowserContext): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface E2ESmtpCapture {
  readonly port: number;
  readonly messages: string[];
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
  smtpPort?: number,
  uiText?: string,
): E2EServer {
  // Below the Linux ephemeral range, so outgoing connections cannot hold a port.
  const portBase = Number(process.env.MUSICOCIEL_E2E_PORT_BASE ?? 24000);
  if (!Number.isInteger(portBase) || portBase < 1024 || portBase > 64000)
    throw new Error("MUSICOCIEL_E2E_PORT_BASE must be an available TCP port");
  const port = portBase + portIndex;
  if (port > 65535)
    throw new Error("MUSICOCIEL_E2E_PORT_BASE leaves no room for E2E workers");
  const localUrl = `http://127.0.0.1:${port}`;
  const libraryPath = join(tempDir, "library");
  const dataPath = join(tempDir, "data");
  let advertisedUrl = localUrl;
  let output = "";
  let serverProcess: ChildProcess | undefined;
  let adminSignedCookie: string | undefined;

  function extractBootstrapUrl(): string | undefined {
    const match = output.match(/First-run admin bootstrap[^:]*:\s*(\S+)/u);
    return match?.[1];
  }

  async function ensureAdminCookie(): Promise<string> {
    if (adminSignedCookie) return adminSignedCookie;
    await expect
      .poll(() => extractBootstrapUrl(), {
        timeout: 5_000,
        intervals: [50, 100, 250],
      })
      .toBeTruthy();
    const url = extractBootstrapUrl();
    const secret = url ? new URL(url).searchParams.get("i") : null;
    if (!secret) throw new Error("Bootstrap URL not found in server output");
    const res = await fetch(`${localUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        name: "Guest",
        password: "e2e-admin-password",
        inviteSecret: secret,
      }),
    });
    if (!res.ok)
      throw new Error(`Admin bootstrap signup failed: ${res.status}`);
    const setCookie = res.headers.get("set-cookie") ?? "";
    const pair = setCookie.split(";")[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new Error("Missing session cookie from signup");
    adminSignedCookie = pair.slice(eq + 1);
    return adminSignedCookie;
  }

  return {
    localUrl,
    port,
    dataDir: dataPath,
    get url() {
      return advertisedUrl;
    },
    output: () => output,
    bootstrapUrl: extractBootstrapUrl,
    async authenticateContext(context: BrowserContext) {
      const value = await ensureAdminCookie();
      const origins = new Set([localUrl, advertisedUrl]);
      await context.addCookies(
        [...origins].map((origin) => ({
          name: "musicociel_session",
          value,
          url: origin,
          httpOnly: true,
          sameSite: "Lax",
        })),
      );
    },
    async start() {
      if (serverProcess) throw new Error("E2E server is already running");
      if (smtpPort || uiText) {
        const configLines = [];
        if (smtpPort)
          configLines.push(
            `publicUrl: ${localUrl}`,
            "smtp:",
            "  host: 127.0.0.1",
            `  port: ${smtpPort}`,
            "  requireTls: false",
            "  from: Musicociel E2E <mail@example.test>",
          );
        if (uiText)
          configLines.push(
            "ui:",
            ...uiText
              .trimEnd()
              .split("\n")
              .map((line) => (line ? `  ${line}` : line)),
          );
        await mkdir(dataPath, { recursive: true });
        await writeFile(
          join(dataPath, "config.yml"),
          `${configLines.join("\n")}\n`,
        );
      }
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
              return (await fetch(`${localUrl}/ui.json`)).status;
            } catch {
              return 0;
            }
          },
          { timeout: 30_000, intervals: [100, 250, 500, 1000] },
        )
        .toBe(200);

      const response = await fetch(`${localUrl}/ui.json`);
      const config = parseYaml<{
        features?: {
          sessions?: false | { urls?: string[] };
        };
      }>(await response.text());
      const urls =
        config.features?.sessions && config.features.sessions.urls
          ? config.features.sessions.urls
          : [];
      advertisedUrl =
        urls.find((candidate) => hasRemoteInterface(candidate)) ?? localUrl;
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

export const test = base.extend<{
  server: E2EServer;
  emptyServer: E2EServer;
  anonymousServer: E2EServer;
  sessionsDisabledServer: E2EServer;
  smtpCapture: E2ESmtpCapture;
  mailEnabledServer: E2EServer;
}>({
  context: async ({ context }, use) => {
    // Most tests exercise indexed-search behavior rather than the sync default.
    await context.addInitScript((storageKey) => {
      if (localStorage.getItem(storageKey) === null)
        localStorage.setItem(storageKey, "true");
    }, automaticLibrarySyncStorageKey);
    await use(context);
  },
  server: async ({ context }, use, testInfo) => {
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

      const server = createServer(tempDir, testInfo.workerIndex * 3);
      try {
        await server.start();
        await server.authenticateContext(context);
        await use(server);
      } finally {
        await server.stop();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  },
  emptyServer: async ({ context }, use, testInfo) => {
    const tempDir = await mkdtemp(join(tmpdir(), "musicociel-empty-e2e-"));
    const server = createServer(tempDir, testInfo.workerIndex * 3 + 1, false);
    try {
      await server.start();
      await server.authenticateContext(context);
      await use(server);
    } finally {
      await server.stop();
      await rm(tempDir, { recursive: true, force: true });
    }
  },
  anonymousServer: async ({ context }, use, testInfo) => {
    const tempDir = await mkdtemp(join(tmpdir(), "musicociel-anonymous-e2e-"));
    const server = createServer(tempDir, testInfo.workerIndex * 3 + 2, false);
    try {
      await server.start();
      await context.clearCookies();
      await expect.poll(() => server.bootstrapUrl()).toBeTruthy();
      await use(server);
    } finally {
      await server.stop();
      await rm(tempDir, { recursive: true, force: true });
    }
  },
  sessionsDisabledServer: async ({ context }, use, testInfo) => {
    const tempDir = await mkdtemp(
      join(tmpdir(), "musicociel-sessions-disabled-e2e-"),
    );
    const server = createServer(
      tempDir,
      testInfo.workerIndex * 3 + 1,
      false,
      undefined,
      "features:\n  sessions: false\n  localSessions: false\n",
    );
    try {
      await server.start();
      await server.authenticateContext(context);
      await use(server);
    } finally {
      await server.stop();
      await rm(tempDir, { recursive: true, force: true });
    }
  },
  smtpCapture: async ({ context }, use) => {
    void context;
    const messages: string[] = [];
    const smtp = new SMTPServer({
      authOptional: true,
      allowInsecureAuth: true,
      hideSTARTTLS: true,
      onData(stream, _session, callback) {
        let raw = "";
        stream.on("data", (chunk: Buffer | string) => {
          raw += chunk.toString();
        });
        stream.on("end", () => {
          messages.push(raw);
          callback(null, "Message accepted");
        });
      },
    });
    await new Promise<void>((resolveListen, reject) => {
      smtp.listen(0, "127.0.0.1", () => {
        const address = smtp.server.address();
        if (!address || typeof address === "string") {
          reject(new Error("Could not allocate SMTP test port"));
          return;
        }
        (smtp as SMTPServer & { testPort?: number }).testPort = address.port;
        resolveListen();
      });
      smtp.server.once("error", reject);
    });
    const port = (smtp as SMTPServer & { testPort: number }).testPort;
    try {
      await use({ port, messages });
    } finally {
      await new Promise<void>((resolveClose) =>
        smtp.close(() => resolveClose()),
      );
    }
  },
  mailEnabledServer: async ({ context, smtpCapture }, use, testInfo) => {
    const tempDir = await mkdtemp(join(tmpdir(), "musicociel-mail-e2e-"));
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
      const server = createServer(
        tempDir,
        testInfo.workerIndex * 3,
        true,
        smtpCapture.port,
      );
      try {
        await server.start();
        await server.authenticateContext(context);
        await use(server);
      } finally {
        await server.stop();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  },
});

export { expect };
