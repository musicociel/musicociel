import { execFileSync } from "node:child_process";
import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPlanRefresh,
  advertisedUrls,
  cliUsageText,
  parseCliArgs,
  runCli,
  startServer,
  type RunningServer,
} from "../src/server/start.js";
import { loadServerConfig } from "../src/server/config.js";
import type { MailMessage, Mailer } from "../src/server/mailer.js";
import { createGitAdminStore } from "../src/server/admin-store.js";
import { createCookieSigner } from "@musicociel/auth/server";

const directories: string[] = [];
const runningServers: RunningServer[] = [];

function makeTestMailer(messages: MailMessage[]): Mailer {
  return {
    async send(message) {
      messages.push(message);
    },
  };
}

function tokenFromMail(
  message: MailMessage,
  purpose: "reset" | "verify",
): string {
  const token = message.text.match(
    new RegExp(`[?&]${purpose}=([^\\s&]+)`, "u"),
  )?.[1];
  if (!token) throw new Error(`Missing ${purpose} token in test mail`);
  return decodeURIComponent(token);
}

function signTestJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: KeyObject,
): string {
  const head = Buffer.from(JSON.stringify(header)).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

function mockOidcProvider(issuer: string, clientId: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const publicJwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: "key-1",
    use: "sig",
    alg: "RS256",
  };
  let currentNonce = "";
  let currentSubject = "";
  const realFetch = globalThis.fetch;
  const discovery = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        });
      }
      if (url === `${issuer}/jwks`) {
        return Response.json({ keys: [publicJwk] });
      }
      if (url === `${issuer}/token`) {
        const idToken = signTestJwt(
          { alg: "RS256", kid: "key-1", typ: "JWT" },
          {
            iss: issuer,
            sub: currentSubject,
            aud: clientId,
            exp: Math.floor(Date.now() / 1000) + 300,
            nonce: currentNonce,
            preferred_username: currentSubject,
            name: currentSubject,
          },
          privateKey,
        );
        return Response.json({ id_token: idToken, access_token: "at" });
      }
      return realFetch(input, init);
    });

  return {
    setIdentity(subject: string, nonce: string) {
      currentSubject = subject;
      currentNonce = nonce;
    },
    restore() {
      discovery.mockRestore();
    },
  };
}

async function createLibrary(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "musicociel-library-"));
  directories.push(path);
  await writeFile(join(path, "song.cho"), "{title: Test Song}\n[C]Hello\n");
  await writeFile(
    join(path, "service.musicociel"),
    "format: musicociel/1\ntype: setlist\ntitle: Service\nentries: []\n",
  );
  return path;
}

async function bootstrapAdmin(
  server: RunningServer,
  baseUrl: string,
): Promise<{ cookie: string }> {
  const url = await server.getBootstrapUrl();
  const secret = url
    ? (new URL(url).searchParams.get("i") ?? undefined)
    : undefined;
  if (!secret) throw new Error("Missing bootstrap invite URL");
  const res = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "admin",
      name: "Admin",
      password: "admin-password-123",
      inviteSecret: secret,
    }),
  });
  if (res.status !== 201)
    throw new Error(`Bootstrap signup failed: ${res.status}`);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Missing session cookie");
  return { cookie };
}

function cookieWithoutElevation(cookie: string, secretHex: string): string {
  const signer = createCookieSigner(Buffer.from(secretHex, "hex"));
  const signed = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));
  const encodedPayload = signed.split(".")[1];
  if (!encodedPayload) throw new Error("Invalid signed session cookie");
  const payload = JSON.parse(
    Buffer.from(encodedPayload, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  delete payload.ele;
  const token = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `musicociel_session=${encodeURIComponent(signer.sign("musicociel_session", token))}`;
}

async function postLoginAttempt(
  baseUrl: string,
  username: string,
  forwardedFor?: string,
): Promise<number> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (forwardedFor !== undefined) headers["X-Forwarded-For"] = forwardedFor;
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers,
    body: JSON.stringify({ username, password: "wrong-password" }),
  });
  return response.status;
}

async function postSignupAttempt(
  baseUrl: string,
  username: string,
  forwardedFor?: string,
): Promise<number> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (forwardedFor !== undefined) headers["X-Forwarded-For"] = forwardedFor;
  const response = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers,
    body: JSON.stringify({ username, password: "signup-password-123" }),
  });
  return response.status;
}

function connectCookieSocket(port: number, cookie: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { Cookie: cookie },
    });
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function nextSocketMessage(
  socket: WebSocket,
  type: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", listener);
      reject(new Error(`Timed out waiting for ${type}`));
    }, 4000);
    const listener = (data: WebSocket.RawData) => {
      const msg = JSON.parse(data.toString()) as Record<string, unknown>;
      if (msg.type !== type) return;
      clearTimeout(timer);
      socket.off("message", listener);
      resolve(msg);
    };
    socket.on("message", listener);
  });
}

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.close()));
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("Musicociel server", () => {
  it("dispatches the public OIDC login, link, and callback routes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-oidc-"));
    directories.push(dataDir);
    const publicUrl = "https://music.example.com";
    const issuer = "https://auth.example.com";
    const realFetch = globalThis.fetch;
    const discovery = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) =>
        input === `${issuer}/.well-known/openid-configuration`
          ? Response.json({
              issuer,
              authorization_endpoint: `${issuer}/authorize`,
              token_endpoint: `${issuer}/token`,
              jwks_uri: `${issuer}/jwks`,
            })
          : realFetch(input, init),
      );
    try {
      const server = await startServer({
        dataDir,
        port: 0,
        host: "127.0.0.1",
        publicUrl,
        oidc: [{ id: "authelia", clientId: "musicociel", issuer }],
      });
      runningServers.push(server);
      const base = `http://127.0.0.1:${server.port}`;
      const login = await fetch(`${base}/auth/oidc/start?provider=authelia`, {
        redirect: "manual",
      });
      expect(login.status).toBe(302);
      const location = new URL(login.headers.get("location") ?? "");
      expect(location.origin).toBe(issuer);
      expect(location.searchParams.get("redirect_uri")).toBe(
        `${publicUrl}/auth/oidc/callback`,
      );
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");

      const link = await fetch(`${base}/auth/oidc/link`, {
        redirect: "manual",
      });
      expect(link.status).toBe(302);
      expect(link.headers.get("location")).toContain("error=sign_in_required");

      const callback = await fetch(`${base}/auth/oidc/callback`, {
        redirect: "manual",
      });
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toContain("error=oidc_failed");

      const unknown = await fetch(`${base}/auth/oidc/start?provider=unknown`, {
        redirect: "manual",
      });
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: "unknown_provider" });
    } finally {
      discovery.mockRestore();
    }
  });

  it("trusts forwarded proto only when trustProxy is enabled", async () => {
    const issuer = "https://auth.example.com";
    const oidcMock = mockOidcProvider(issuer, "musicociel");
    try {
      for (const trustProxy of [false, true]) {
        const dataDir = await mkdtemp(
          join(tmpdir(), `musicociel-forwarded-proto-${trustProxy}-`),
        );
        directories.push(dataDir);
        const server = await startServer({
          dataDir,
          port: 0,
          host: "127.0.0.1",
          trustProxy,
          oidc: [{ id: "authelia", clientId: "musicociel", issuer }],
        });
        runningServers.push(server);
        const base = `http://127.0.0.1:${server.port}`;
        const login = await fetch(`${base}/auth/oidc/start?provider=authelia`, {
          headers: { "X-Forwarded-Proto": "https" },
          redirect: "manual",
        });
        expect(login.status).toBe(302);
        const location = new URL(login.headers.get("location") ?? "");
        const expectedScheme = trustProxy ? "https" : "http";
        expect(location.searchParams.get("redirect_uri")).toBe(
          `${expectedScheme}://127.0.0.1:${server.port}/auth/oidc/callback`,
        );
        expect((login.headers.get("set-cookie") ?? "").includes("Secure")).toBe(
          trustProxy,
        );
      }
    } finally {
      oidcMock.restore();
    }
  });

  it("uses effective anonymous rights for public OIDC provisioning while invites remain additive", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-oidc-public-"));
    directories.push(dataDir);
    const issuer = "https://auth.example.com";
    const oidcMock = mockOidcProvider(issuer, "musicociel");

    try {
      const server = await startServer({
        dataDir,
        port: 0,
        host: "127.0.0.1",
        oidc: [{ id: "authelia", clientId: "musicociel", issuer }],
      });
      runningServers.push(server);
      const base = `http://127.0.0.1:${server.port}`;
      const bootstrapUrl = await server.getBootstrapUrl();
      const bootstrapSecret = bootstrapUrl
        ? (new URL(bootstrapUrl).searchParams.get("i") ?? undefined)
        : undefined;
      const bootstrap = await fetch(`${base}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "oidc-public-admin",
          password: "admin-password-123",
          inviteSecret: bootstrapSecret,
        }),
      });
      expect(bootstrap.status).toBe(201);
      const adminCookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;
      const headers = {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      };

      const attemptOidc = async (subject: string, invite?: string) => {
        const start = await fetch(
          `${base}/auth/oidc/start?provider=authelia${invite ? `&invite=${encodeURIComponent(invite)}` : ""}`,
          { redirect: "manual" },
        );
        expect(start.status).toBe(302);
        const authorization = new URL(start.headers.get("location") ?? "");
        const state = authorization.searchParams.get("state") ?? "";
        oidcMock.setIdentity(
          subject,
          authorization.searchParams.get("nonce") ?? "",
        );
        const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
        return fetch(
          `${base}/auth/oidc/callback?code=code&state=${encodeURIComponent(state)}`,
          { headers: { Cookie: stateCookie }, redirect: "manual" },
        );
      };
      const expectSignInRefused = async (response: Response) => {
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toContain(
          "error=oidc_signin_not_allowed",
        );
        expect(response.headers.get("set-cookie") ?? "").not.toContain(
          "musicociel_session=",
        );
      };

      const userOnlyGrant = await fetch(`${base}/api/auth/grants`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          subject: "user",
          scope: "auth:oidc:authelia",
          roles: ["signIn"],
        }),
      });
      expect(userOnlyGrant.status).toBe(200);
      await expectSignInRefused(await attemptOidc("user-only-person"));

      const inviteResponse = await fetch(`${base}/api/auth/invites`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          label: "OIDC invite",
          grants: [{ scope: "auth:oidc:authelia", roles: ["signIn"] }],
        }),
      });
      expect(inviteResponse.status).toBe(201);
      const { invite } = (await inviteResponse.json()) as {
        invite: { secret: string };
      };
      const invited = await attemptOidc("invited-person", invite.secret);
      expect(invited.status).toBe(302);
      expect(invited.headers.get("set-cookie") ?? "").toContain(
        "musicociel_session=",
      );

      const publicGrant = await fetch(`${base}/api/auth/grants`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          subject: "anonymous",
          scope: "auth:oidc:authelia",
          roles: ["signIn"],
        }),
      });
      expect(publicGrant.status).toBe(200);
      await expectSignInRefused(await attemptOidc("locked-public-person"));

      const locksResponse = await fetch(`${base}/api/auth/locks`, {
        headers: { Cookie: adminCookie },
      });
      const { locks } = (await locksResponse.json()) as {
        locks: Array<{ id: string; subject?: string; scope?: string }>;
      };
      const anonymousLock = locks.find(
        (lock) => lock.subject === "anonymous" && lock.scope === "auth:oidc:",
      );
      expect(anonymousLock).toBeDefined();
      const removeLock = await fetch(
        `${base}/api/auth/locks/${encodeURIComponent(anonymousLock!.id)}`,
        { method: "DELETE", headers: { Cookie: adminCookie } },
      );
      expect(removeLock.status).toBe(204);
      const publicSignup = await attemptOidc("public-person");
      expect(publicSignup.status).toBe(302);
      expect(publicSignup.headers.get("set-cookie") ?? "").toContain(
        "musicociel_session=",
      );
    } finally {
      oidcMock.restore();
    }
  });

  it("requires elevation when linking OIDC identities at start and callback", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-oidc-link-"));
    directories.push(dataDir);
    const secretHex = "02".repeat(32);
    const cookieSecretFile = join(dataDir, "cookie-secret");
    await writeFile(cookieSecretFile, secretHex, "utf8");
    const issuer = "https://auth.example.com";
    const oidcMock = mockOidcProvider(issuer, "musicociel");

    try {
      const server = await startServer({
        dataDir,
        port: 0,
        host: "127.0.0.1",
        cookieSecretFile,
        oidc: [{ id: "authelia", clientId: "musicociel", issuer }],
      });
      runningServers.push(server);
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const { cookie } = await bootstrapAdmin(server, baseUrl);
      const unelevatedCookie = cookieWithoutElevation(cookie, secretHex);

      const unelevatedStart = await fetch(
        `${baseUrl}/auth/oidc/link?provider=authelia`,
        {
          headers: { Cookie: unelevatedCookie },
          redirect: "manual",
        },
      );
      expect(unelevatedStart.status).toBe(302);
      expect(unelevatedStart.headers.get("location")).toContain(
        "error=elevation_required",
      );
      expect(unelevatedStart.headers.get("set-cookie") ?? "").not.toContain(
        "musicociel_oidc_state=",
      );

      const startLink = async (sessionCookie: string) => {
        const start = await fetch(
          `${baseUrl}/auth/oidc/link?provider=authelia&returnTo=%2Fauth%2Faccount`,
          { headers: { Cookie: sessionCookie }, redirect: "manual" },
        );
        expect(start.status).toBe(302);
        const authorization = new URL(start.headers.get("location") ?? "");
        const state = authorization.searchParams.get("state") ?? "";
        const nonce = authorization.searchParams.get("nonce") ?? "";
        const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
        return { state, nonce, stateCookie };
      };
      const completeLink = async (
        state: string,
        nonce: string,
        subject: string,
        sessionCookie: string,
        stateCookie: string,
      ) => {
        oidcMock.setIdentity(subject, nonce);
        return fetch(
          `${baseUrl}/auth/oidc/callback?code=code&state=${encodeURIComponent(state)}`,
          {
            headers: { Cookie: `${stateCookie}; ${sessionCookie}` },
            redirect: "manual",
          },
        );
      };
      const { state, nonce, stateCookie } = await startLink(cookie);
      const expiredCallback = await completeLink(
        state,
        nonce,
        "expired-link-subject",
        unelevatedCookie,
        stateCookie,
      );
      expect(expiredCallback.status).toBe(302);
      expect(expiredCallback.headers.get("location")).toContain(
        "error=elevation_required",
      );
      expect(expiredCallback.headers.get("set-cookie")).toContain(
        "musicociel_oidc_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
      );

      const uiConfig = async () => {
        const response = await fetch(`${baseUrl}/api/auth/ui/config`, {
          headers: { Cookie: cookie },
        });
        expect(response.status).toBe(200);
        return (await response.json()) as {
          user?: { identities: Array<{ provider: string; subject: string }> };
        };
      };
      expect(
        (await uiConfig()).user?.identities.some(
          (identity) => identity.provider === "authelia",
        ),
      ).toBe(false);

      const positive = await startLink(cookie);
      const linked = await completeLink(
        positive.state,
        positive.nonce,
        "elevated-link-subject",
        cookie,
        positive.stateCookie,
      );
      expect(linked.status).toBe(302);
      expect(linked.headers.get("location")).toBe("/auth/account");
      expect(linked.headers.get("set-cookie")).toContain(
        "musicociel_oidc_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
      );
      expect(
        (await uiConfig()).user?.identities.some(
          (identity) =>
            identity.provider === "authelia" &&
            identity.subject === "elevated-link-subject",
        ),
      ).toBe(true);
    } finally {
      oidcMock.restore();
    }
  });

  it("paginates users and resolves named directory entries for scope owners", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-directory-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie: adminCookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    };

    const created = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "owner",
        name: "Library Owner",
        password: "owner-password-123",
      }),
    });
    expect(created.status).toBe(201);
    const owner = (await created.json()) as { id: string };

    const grant = await fetch(`${baseUrl}/api/auth/grants`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        subject: `user:${owner.id}`,
        scope: "library:hymns",
        roles: ["owner"],
      }),
    });
    expect(grant.status).toBe(200);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "owner",
        password: "owner-password-123",
      }),
    });
    expect(login.status).toBe(200);
    const ownerCookie = login.headers.get("set-cookie")?.split(";")[0];
    expect(ownerCookie).toBeTruthy();

    const users = await fetch(`${baseUrl}/api/auth/users?q=owner&limit=1`, {
      headers: { Cookie: adminCookie },
    });
    expect(users.status).toBe(200);
    expect(users.headers.get("cache-control")).toBe("no-store");
    expect(await users.json()).toMatchObject({
      items: [{ name: "Library Owner", local: true }],
      total: 1,
      offset: 0,
      limit: 1,
    });

    const single = await fetch(`${baseUrl}/api/auth/users/${owner.id}`, {
      headers: { Cookie: adminCookie },
    });
    expect(single.status).toBe(200);
    expect(await single.json()).toMatchObject({
      id: owner.id,
      name: "Library Owner",
      hasPassword: true,
    });
    const forbidden = await fetch(`${baseUrl}/api/auth/users/${owner.id}`, {
      headers: { Cookie: ownerCookie! },
    });
    expect(forbidden.status).toBe(403);
    const missing = await fetch(`${baseUrl}/api/auth/users/missing`, {
      headers: { Cookie: adminCookie },
    });
    expect(missing.status).toBe(404);

    const directoryQuery = new URLSearchParams({
      kind: "user",
      q: "owner",
      limit: "10",
    });
    const directory = await fetch(
      `${baseUrl}/api/auth/directory?${directoryQuery}`,
      { headers: { Cookie: ownerCookie! } },
    );
    expect(directory.status).toBe(200);
    expect(directory.headers.get("cache-control")).toBe("no-store");
    expect(await directory.json()).toMatchObject({
      items: [
        {
          subject: `user:${owner.id}`,
          kind: "user",
          name: "Library Owner",
        },
      ],
      total: 1,
      offset: 0,
      limit: 10,
    });
    const ownerEntry = (
      (await fetch(
        `${baseUrl}/api/auth/directory?${new URLSearchParams({ subjects: `user:${owner.id},anonymous,user:missing` })}`,
        { headers: { Cookie: ownerCookie! } },
      ).then((response) => response.json())) as {
        items: Array<{
          subject: string;
          kind: string;
          name: string;
          details?: unknown;
        }>;
      }
    ).items;
    expect(ownerEntry).toEqual([
      {
        subject: `user:${owner.id}`,
        kind: "user",
        name: "Library Owner",
        details: { stableId: "owner" },
      },
      {
        subject: "anonymous",
        kind: "anonymous",
        name: "anonymous",
      },
      { subject: "user:missing", kind: "user", name: "Unknown" },
    ]);
  });

  it("throttles login and signup attempts per normalized username", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-throttle-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie: adminCookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    };

    for (const username of ["a", "b"]) {
      const created = await fetch(`${baseUrl}/api/auth/users`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          username,
          password: `${username}-password-123`,
        }),
      });
      expect(created.status).toBe(201);
    }

    let loginAStatus = 0;
    for (let attempt = 0; attempt < 20 && loginAStatus !== 429; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "A", password: "wrong-password" }),
      });
      loginAStatus = response.status;
      if (loginAStatus !== 429) expect(loginAStatus).toBe(401);
    }
    expect(loginAStatus).toBe(429);

    const loginB = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "b", password: "b-password-123" }),
    });
    expect(loginB.status).toBe(200);
    const loginA = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "a", password: "a-password-123" }),
    });
    expect(loginA.status).toBe(429);

    const inviteResponse = await fetch(`${baseUrl}/api/auth/invites`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        label: "Throttle test",
        groups: [],
        grants: [{ scope: "auth", roles: ["localPassword"] }],
        expiresInMinutes: 24 * 60,
      }),
    });
    expect(inviteResponse.status).toBe(201);
    const { invite } = (await inviteResponse.json()) as {
      invite: { secret: string };
    };

    let signupAStatus = 0;
    for (let attempt = 0; attempt < 20 && signupAStatus !== 429; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "SIGNUP-A",
          password: "signup-a-password-123",
          inviteSecret: "invalid-invite",
        }),
      });
      signupAStatus = response.status;
      if (signupAStatus !== 429) expect(signupAStatus).toBe(403);
    }
    expect(signupAStatus).toBe(429);

    const signupB = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "signup-b",
        password: "signup-b-password-123",
        inviteSecret: invite.secret,
      }),
    });
    expect(signupB.status).toBe(201);
    const signupA = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "signup-a",
        password: "signup-a-password-123",
        inviteSecret: invite.secret,
      }),
    });
    expect(signupA.status).toBe(429);
  });

  it("throttles email verification by user and normalized recipient", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-verify-throttle-"),
    );
    directories.push(dataDir);
    const messages: MailMessage[] = [];
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      publicUrl: "https://musicociel.example/base",
      smtp: {
        host: "127.0.0.1",
        port: 2525,
        secure: false,
        from: "Musicociel <no-reply@example.test>",
      },
      testMailer: makeTestMailer(messages),
    } as Parameters<typeof startServer>[0]);
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie: adminCookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    };

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/auth/me/email`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          email: `user-limit-${String(attempt)}@example.test`,
        }),
      });
      expect(response.status).toBe(200);
    }
    const limitedUser = await fetch(`${baseUrl}/api/auth/me/email`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ email: "user-limit-six@example.test" }),
    });
    expect(limitedUser.status).toBe(429);
    expect(await limitedUser.json()).toEqual({ error: "rate_limited" });

    const cookies: string[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const username = `verify-user-${String(attempt)}`;
      const password = `verify-password-${String(attempt)}`;
      const created = await fetch(`${baseUrl}/api/auth/users`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ username, password }),
      });
      expect(created.status).toBe(201);

      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";")[0];
      expect(cookie).toBeTruthy();
      cookies.push(cookie!);
    }

    for (const [attempt, cookie] of cookies.entries()) {
      const response = await fetch(`${baseUrl}/api/auth/me/email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
        },
        body: JSON.stringify({
          email:
            attempt % 2 === 0 ? "Shared@example.test" : "shared@example.test",
        }),
      });
      expect(response.status).toBe(attempt < 5 ? 200 : 429);
      if (attempt === 5)
        expect(await response.json()).toEqual({ error: "rate_limited" });
    }
  });

  it("ignores spoofed forwarded addresses when trustProxy is disabled", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-untrusted-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      trustProxy: false,
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    for (let attempt = 0; attempt < 60; attempt += 1) {
      expect(
        await postLoginAttempt(
          baseUrl,
          `untrusted-${attempt}`,
          `198.51.100.${attempt + 1}`,
        ),
      ).toBe(401);
    }
    expect(
      await postLoginAttempt(baseUrl, "untrusted-over", "203.0.113.90"),
    ).toBe(429);
  });

  it("applies separate aggregate limits to trusted forwarded login and signup addresses", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-proxy-"));
    directories.push(dataDir);
    const previousTrustProxy = process.env.MUSICOCIEL_TRUST_PROXY;
    process.env.MUSICOCIEL_TRUST_PROXY = "1";
    let server: RunningServer | undefined;
    try {
      server = await runCli(
        ["--data", dataDir, "--host", "127.0.0.1", "--port", "0"],
        () => {},
      );
    } finally {
      if (previousTrustProxy === undefined)
        delete process.env.MUSICOCIEL_TRUST_PROXY;
      else process.env.MUSICOCIEL_TRUST_PROXY = previousTrustProxy;
    }
    if (!server) throw new Error("CLI server failed to start");
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    for (let attempt = 0; attempt < 60; attempt += 1) {
      expect(
        await postLoginAttempt(
          baseUrl,
          `proxy-login-${attempt}`,
          `203.0.113.1, 1.2.3.4`,
        ),
      ).toBe(401);
    }
    expect(
      await postLoginAttempt(
        baseUrl,
        "proxy-login-over",
        "198.51.100.2, 1.2.3.4",
      ),
    ).toBe(429);
    expect(
      await postLoginAttempt(baseUrl, "proxy-login-other", "5.6.7.8"),
    ).toBe(401);

    for (let attempt = 0; attempt < 60; attempt += 1) {
      expect(
        await postSignupAttempt(
          baseUrl,
          `proxy-signup-${attempt}`,
          `203.0.113.1, 1.2.3.4`,
        ),
      ).toBe(403);
    }
    expect(
      await postSignupAttempt(
        baseUrl,
        "proxy-signup-over",
        "198.51.100.2, 1.2.3.4",
      ),
    ).toBe(429);
    expect(
      await postSignupAttempt(baseUrl, "proxy-signup-other", "5.6.7.8"),
    ).toBe(403);
  });

  it("aggregates direct authentication attempts by socket address", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-direct-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      trustProxy: false,
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    for (let attempt = 0; attempt < 60; attempt += 1) {
      expect(await postLoginAttempt(baseUrl, `direct-${attempt}`)).toBe(401);
    }
    expect(await postLoginAttempt(baseUrl, "direct-over")).toBe(429);
  });

  it("prunes stale login throttle buckets after the rate window", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-prune-"));
    directories.push(dataDir);
    let now = Date.now();
    const dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const mapDeleteSpy = vi.spyOn(Map.prototype, "delete");
    try {
      const server = await startServer({
        dataDir,
        port: 0,
        host: "127.0.0.1",
      });
      runningServers.push(server);
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const { cookie: adminCookie } = await bootstrapAdmin(server, baseUrl);
      const created = await fetch(`${baseUrl}/api/auth/users`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
        },
        body: JSON.stringify({
          username: "a",
          password: "a-password-123",
        }),
      });
      expect(created.status).toBe(201);

      let loginAStatus = 0;
      for (
        let attempt = 0;
        attempt < 20 && loginAStatus !== 429;
        attempt += 1
      ) {
        const response = await fetch(`${baseUrl}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "A", password: "wrong-password" }),
        });
        loginAStatus = response.status;
        if (loginAStatus !== 429) expect(loginAStatus).toBe(401);
      }
      expect(loginAStatus).toBe(429);

      now += 60_001;
      const retry = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "a", password: "wrong-password" }),
      });
      expect(retry.status).toBe(401);
      expect(
        mapDeleteSpy.mock.calls.some(
          ([key]) =>
            typeof key === "string" &&
            key.startsWith("login:") &&
            key.endsWith(":a"),
        ),
      ).toBe(true);
    } finally {
      mapDeleteSpy.mockRestore();
      dateNowSpy.mockRestore();
    }
  });

  it("lists PAT owners and permissions for administrators and lets them revoke tokens", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-pat-admin-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie: adminCookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    };

    const createdUser = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "token-member",
        name: "Token Member",
        password: "member-password-123",
      }),
    });
    expect(createdUser.status).toBe(201);

    const memberLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "token-member",
        password: "member-password-123",
      }),
    });
    expect(memberLogin.status).toBe(200);
    const memberCookie = memberLogin.headers.get("set-cookie")?.split(";")[0];
    expect(memberCookie).toBeDefined();
    const memberHeaders = {
      "Content-Type": "application/json",
      Cookie: memberCookie ?? "",
    };

    const memberTokenResponse = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: memberHeaders,
      body: JSON.stringify({ label: "Member automation" }),
    });
    expect(memberTokenResponse.status).toBe(201);
    const memberToken = (await memberTokenResponse.json()) as {
      token: string;
      pat: { id: string; userId: string };
    };
    expect(memberToken.token).toHaveLength("mcpat_".length + 64);

    const adminTokenResponse = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        label: "Admin library sync",
        scopes: [{ scope: "library:hymns", rights: ["viewer", "git_pull"] }],
      }),
    });
    expect(adminTokenResponse.status).toBe(201);
    const adminToken = (await adminTokenResponse.json()) as {
      pat: { id: string };
    };

    const adminListResponse = await fetch(`${baseUrl}/api/auth/tokens?all=1`, {
      headers: { Cookie: adminCookie },
    });
    expect(adminListResponse.status).toBe(200);
    const adminList = (await adminListResponse.json()) as Array<{
      id: string;
      label: string;
      userId: string;
      userName?: string;
      scopes?: Array<{ scope: string; rights: string[] }>;
    }>;
    const listedMemberToken = adminList.find(
      (token) => token.id === memberToken.pat.id,
    );
    expect(listedMemberToken?.userName).toBe("Token Member");
    expect(listedMemberToken?.userId).toBe(memberToken.pat.userId);
    const listedAdminToken = adminList.find(
      (token) => token.id === adminToken.pat.id,
    );
    expect(listedAdminToken?.userName).toBe("Admin");
    expect(listedAdminToken?.scopes).toEqual([
      { scope: "library:hymns", rights: ["viewer", "git_pull"] },
    ]);

    const memberListResponse = await fetch(`${baseUrl}/api/auth/tokens?all=1`, {
      headers: { Cookie: memberCookie ?? "" },
    });
    expect(memberListResponse.status).toBe(200);
    const memberList = (await memberListResponse.json()) as Array<{
      id: string;
    }>;
    expect(memberList.map((token) => token.id)).toEqual([memberToken.pat.id]);

    const memberRevokeAdmin = await fetch(
      `${baseUrl}/api/auth/tokens/${encodeURIComponent(adminToken.pat.id)}`,
      { method: "DELETE", headers: { Cookie: memberCookie ?? "" } },
    );
    expect(memberRevokeAdmin.status).toBe(404);

    const adminRevokeMember = await fetch(
      `${baseUrl}/api/auth/tokens/${encodeURIComponent(memberToken.pat.id)}`,
      { method: "DELETE", headers: { Cookie: adminCookie } },
    );
    expect(adminRevokeMember.status).toBe(200);
    const afterRevokeResponse = await fetch(
      `${baseUrl}/api/auth/tokens?all=1`,
      { headers: { Cookie: adminCookie } },
    );
    const afterRevoke = (await afterRevokeResponse.json()) as Array<{
      id: string;
    }>;
    expect(afterRevoke.map((token) => token.id)).not.toContain(
      memberToken.pat.id,
    );
  });

  it("updates the current account and rejects PAT access to profile changes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-account-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);
    const cookieHeaders = {
      "Content-Type": "application/json",
      Cookie: cookie,
    };

    const renamed = await fetch(`${baseUrl}/api/auth/me`, {
      method: "PATCH",
      headers: cookieHeaders,
      body: JSON.stringify({ name: "  New Display Name  " }),
    });
    expect(renamed.status).toBe(200);
    expect(
      ((await renamed.json()) as { user: { name: string } }).user.name,
    ).toBe("New Display Name");

    const emptyName = await fetch(`${baseUrl}/api/auth/me`, {
      method: "PATCH",
      headers: cookieHeaders,
      body: JSON.stringify({ name: "   " }),
    });
    expect(emptyName.status).toBe(400);
    expect(await emptyName.json()).toEqual({ error: "invalid_name" });

    const createdPat = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: cookieHeaders,
      body: JSON.stringify({ label: "account route test" }),
    });
    expect(createdPat.status).toBe(201);
    const { token } = (await createdPat.json()) as { token: string };
    const patHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    const patRename = await fetch(`${baseUrl}/api/auth/me`, {
      method: "PATCH",
      headers: patHeaders,
      body: JSON.stringify({ name: "PAT change" }),
    });
    expect(patRename.status).toBe(403);

    const localCredential = await fetch(`${baseUrl}/api/auth/me/local`, {
      method: "POST",
      headers: cookieHeaders,
      body: JSON.stringify({
        username: "route-local-user",
        password: "local-password-123",
      }),
    });
    expect(localCredential.status).toBe(200);
    const rotatedCookie =
      localCredential.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(rotatedCookie).toContain("musicociel_session=");
    expect(rotatedCookie).not.toBe(cookie);
    expect(
      (
        (await localCredential.json()) as {
          user: { localUsername?: string };
        }
      ).user.localUsername,
    ).toBe("route-local-user");

    // Old session cookie is invalidated after password rotation.
    const oldSessionUsers = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { Cookie: cookie },
    });
    expect(oldSessionUsers.status).toBe(403);

    // New session cookie preserves admin permissions, survives profile edits, and supports repeated rotations.
    const rotatedHeaders = {
      "Content-Type": "application/json",
      Cookie: rotatedCookie,
    };
    const renamedAfterRotation = await fetch(`${baseUrl}/api/auth/me`, {
      method: "PATCH",
      headers: rotatedHeaders,
      body: JSON.stringify({ name: "Rotated User" }),
    });
    expect(renamedAfterRotation.status).toBe(200);
    expect(
      ((await renamedAfterRotation.json()) as { user: { name: string } }).user
        .name,
    ).toBe("Rotated User");
    const usersAfterRename = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { Cookie: rotatedCookie },
    });
    expect(usersAfterRename.status).toBe(200);

    const secondRotation = await fetch(`${baseUrl}/api/auth/me/local`, {
      method: "POST",
      headers: rotatedHeaders,
      body: JSON.stringify({
        username: "route-local-user",
        password: "local-password-789",
      }),
    });
    expect(secondRotation.status).toBe(200);
    const rotatedCookie2 =
      secondRotation.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(rotatedCookie2).toContain("musicociel_session=");
    expect(rotatedCookie2).not.toBe(rotatedCookie);

    const prevRotatedUsers = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { Cookie: rotatedCookie },
    });
    expect(prevRotatedUsers.status).toBe(403);
    const secondRotatedUsers = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { Cookie: rotatedCookie2 },
    });
    expect(secondRotatedUsers.status).toBe(200);

    const patLocalCredential = await fetch(`${baseUrl}/api/auth/me/local`, {
      method: "POST",
      headers: patHeaders,
      body: JSON.stringify({
        username: "blocked-local-user",
        password: "local-password-123",
      }),
    });
    expect(patLocalCredential.status).toBe(403);
  });

  it("requires elevation for auth, library, display-group, and settings mutations", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-elevation-gate-"));
    directories.push(dataDir);
    const secretHex = "01".repeat(32);
    const cookieSecretFile = join(dataDir, "cookie-secret");
    await writeFile(cookieSecretFile, secretHex, "utf8");
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      cookieSecretFile,
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);
    const unelevatedCookie = cookieWithoutElevation(cookie, secretHex);
    const unelevatedHeaders = {
      "Content-Type": "application/json",
      Cookie: unelevatedCookie,
    };

    for (const [method, path, body] of [
      ["POST", "/api/auth/groups", { name: "Stage" }],
      ["POST", "/api/libraries", { name: "protected-library" }],
      ["POST", "/api/display-groups", { name: "Screens" }],
      ["PATCH", "/api/auth/settings", { passwordPolicy: { minLength: 10 } }],
    ] as const) {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: unelevatedHeaders,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "elevation_required" });
    }

    const signedOut = await fetch(`${baseUrl}/api/auth/me`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Guest" }),
    });
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: "sign_in_required" });

    const readOnly = await fetch(`${baseUrl}/api/libraries`, {
      headers: { Cookie: unelevatedCookie },
    });
    expect(readOnly.status).toBe(200);

    const elevate = await fetch(`${baseUrl}/api/auth/me/elevate`, {
      method: "POST",
      headers: unelevatedHeaders,
      body: JSON.stringify({ password: "admin-password-123" }),
    });
    expect(elevate.status).toBe(200);
    const elevatedCookie = elevate.headers.get("set-cookie")?.split(";")[0];
    expect(elevatedCookie).toBeTruthy();
    const createGroup = await fetch(`${baseUrl}/api/auth/groups`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: elevatedCookie!,
      },
      body: JSON.stringify({ name: "Stage" }),
    });
    expect(createGroup.status).toBe(201);
  });

  it("re-authenticates a session for elevated actions with the current password", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-elevation-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);

    const wrong = await fetch(`${baseUrl}/api/auth/me/elevate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ password: "wrong-password" }),
    });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "invalid_credentials" });

    const elevated = await fetch(`${baseUrl}/api/auth/me/elevate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ password: "admin-password-123" }),
    });
    expect(elevated.status).toBe(200);
    const body = (await elevated.json()) as { elevatedUntil: string };
    expect(Date.parse(body.elevatedUntil)).toBeGreaterThan(Date.now());
    expect(elevated.headers.get("set-cookie")).toContain("musicociel_session=");
  });

  it("supports verified-email password resets and one-time set-password links", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-reset-routes-"));
    directories.push(dataDir);
    const messages: MailMessage[] = [];
    const fixedNow = Date.now();
    const serverConfig = {
      dataDir,
      port: 0,
      host: "127.0.0.1",
      publicUrl: "https://musicociel.example/base",
      smtp: {
        host: "127.0.0.1",
        port: 2525,
        secure: false,
        from: "Musicociel <no-reply@example.test>",
      },
      testNow: () => fixedNow,
      testMailer: makeTestMailer(messages),
    } as Parameters<typeof startServer>[0];
    const server = await startServer(serverConfig);
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: cookie,
    };

    const apiConfig = await fetch(`${baseUrl}/api/config`);
    expect((await apiConfig.json()).mail).toBe(true);

    const createdResponse = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "member",
        name: "Member User",
        email: "member@example.test",
        password: "initial-password",
      }),
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { id: string };
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    const verifyToken = tokenFromMail(messages[0]!, "verify");

    const unknownForgot = await fetch(`${baseUrl}/api/auth/password/forgot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "missing-user" }),
    });
    expect(unknownForgot.status).toBe(202);
    const unverifiedForgot = await fetch(
      `${baseUrl}/api/auth/password/forgot`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "member@example.test" }),
      },
    );
    expect(unverifiedForgot.status).toBe(202);
    const unverifiedResetEmail = await fetch(
      `${baseUrl}/api/auth/users/${created.id}/reset-email`,
      { method: "POST", headers: adminHeaders },
    );
    expect(unverifiedResetEmail.status).toBe(409);
    expect(await unverifiedResetEmail.json()).toEqual({
      error: "email_not_verified",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(messages).toHaveLength(1);

    const verified = await fetch(`${baseUrl}/api/auth/email/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: verifyToken }),
    });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ ok: true });

    const forgot = await fetch(`${baseUrl}/api/auth/password/forgot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "MEMBER@example.test" }),
    });
    expect(forgot.status).toBe(202);
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    const resetToken = tokenFromMail(messages[1]!, "reset");
    const reset = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: resetToken,
        password: "replacement-password",
      }),
    });
    expect(reset.status).toBe(200);
    const reusedToken = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: resetToken,
        password: "another-password",
      }),
    });
    expect(reusedToken.status).toBe(400);
    expect(await reusedToken.json()).toEqual({ error: "invalid_token" });
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "member",
        password: "replacement-password",
      }),
    });
    expect(login.status).toBe(200);

    const resetEmail = await fetch(
      `${baseUrl}/api/auth/users/${created.id}/reset-email`,
      { method: "POST", headers: adminHeaders },
    );
    expect(resetEmail.status).toBe(202);
    await vi.waitFor(() => expect(messages).toHaveLength(3));
    expect(tokenFromMail(messages[2]!, "reset")).toBeTruthy();

    const pendingResponse = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ username: "pending-user" }),
    });
    expect(pendingResponse.status).toBe(201);
    const pending = (await pendingResponse.json()) as {
      id: string;
      hasPassword: boolean;
    };
    expect(pending.hasPassword).toBe(false);
    const passwordlessLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "pending-user",
        password: "initial-password",
      }),
    });
    expect(passwordlessLogin.status).toBe(401);

    const linkResponse = await fetch(
      `${baseUrl}/api/auth/users/${pending.id}/reset-link`,
      { method: "POST", headers: adminHeaders },
    );
    expect(linkResponse.status).toBe(200);
    const linkData = (await linkResponse.json()) as {
      url: string;
      expiresAt: string;
    };
    expect(linkData.url).toContain(
      "https://musicociel.example/base/auth/login?reset=",
    );
    expect(Date.parse(linkData.expiresAt) - fixedNow).toBe(24 * 60 * 60 * 1000);
    const setupToken = new URL(linkData.url).searchParams.get("reset");
    expect(setupToken).toBeTruthy();
    const setup = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: setupToken,
        password: "created-password",
      }),
    });
    expect(setup.status).toBe(200);

    const changedEmail = await fetch(`${baseUrl}/api/auth/me/email`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ email: "admin@example.test" }),
    });
    expect(changedEmail.status).toBe(200);
    const changedEmailBody = (await changedEmail.json()) as {
      verificationSent: boolean;
    };
    expect(changedEmailBody.verificationSent).toBe(true);
    await vi.waitFor(() => expect(messages).toHaveLength(4));
    const changeVerifyToken = tokenFromMail(messages[3]!, "verify");
    const verifyChangedEmail = await fetch(`${baseUrl}/api/auth/email/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: changeVerifyToken }),
    });
    expect(verifyChangedEmail.status).toBe(200);
    const verifiedForgot = await fetch(`${baseUrl}/api/auth/password/forgot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@example.test" }),
    });
    expect(verifiedForgot.status).toBe(202);
    await vi.waitFor(() => expect(messages).toHaveLength(5));

    const secondEmailChange = await fetch(`${baseUrl}/api/auth/me/email`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ email: "new-admin@example.test" }),
    });
    expect(secondEmailChange.status).toBe(200);
    await vi.waitFor(() => expect(messages).toHaveLength(7));
    const newAddressMessage = messages.find(
      (message) => message.to === "new-admin@example.test",
    );
    const oldAddressNotice = messages.find(
      (message) =>
        message.to === "admin@example.test" &&
        message.subject.includes("e-mail change"),
    );
    expect(newAddressMessage).toBeDefined();
    expect(oldAddressNotice).toBeDefined();
    const secondVerifyToken = tokenFromMail(newAddressMessage!, "verify");
    const verifySecondEmail = await fetch(`${baseUrl}/api/auth/email/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: secondVerifyToken }),
    });
    expect(verifySecondEmail.status).toBe(200);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/auth/password/forgot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "Throttle-Me" }),
      });
      expect(response.status).toBe(202);
    }
    const limitedForgot = await fetch(`${baseUrl}/api/auth/password/forgot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "throttle-me" }),
    });
    expect(limitedForgot.status).toBe(429);

    for (let attempt = 0; attempt < 57; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/auth/password/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: `invalid-${String(attempt)}`,
          password: "replacement-password",
        }),
      });
      expect(response.status).toBe(400);
    }
    const limitedReset = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "another-invalid-token",
        password: "replacement-password",
      }),
    });
    expect(limitedReset.status).toBe(429);

    const patResponse = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ label: "reset test" }),
    });
    expect(patResponse.status).toBe(201);
    const pat = (await patResponse.json()) as { token: string };
    const patReset = await fetch(`${baseUrl}/api/auth/password/forgot`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pat.token}`,
      },
      body: JSON.stringify({ username: "member" }),
    });
    expect(patReset.status).toBe(403);
  });

  it("requires a password change when login uses a password outside the current policy", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-policy-change-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: cookie,
    };

    const created = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ username: "member", password: "weakpass" }),
    });
    expect(created.status).toBe(201);

    const stricter = await fetch(`${baseUrl}/api/auth/settings`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({
        passwordPolicy: {
          minLength: 12,
          requireUppercase: true,
          requireDigit: true,
        },
      }),
    });
    expect(stricter.status).toBe(200);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "member", password: "weakpass" }),
    });
    expect(login.status).toBe(403);
    expect(login.headers.get("set-cookie")).toBeNull();
    const challenge = (await login.json()) as {
      error: string;
      resetToken?: string;
      expiresAt?: string;
    };
    expect(challenge.error).toBe("password_change_required");
    expect(challenge.resetToken).toBeTruthy();
    expect(Date.parse(challenge.expiresAt ?? "")).toBeGreaterThan(Date.now());

    const stillWeak = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: challenge.resetToken,
        password: "stillweak1",
      }),
    });
    expect(stillWeak.status).toBe(400);

    const changed = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: challenge.resetToken,
        password: "StrongPass123",
      }),
    });
    expect(changed.status).toBe(200);
    const reused = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: challenge.resetToken,
        password: "AnotherPass123",
      }),
    });
    expect(reused.status).toBe(400);

    const oldLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "member", password: "weakpass" }),
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "member", password: "StrongPass123" }),
    });
    expect(newLogin.status).toBe(200);
    expect(newLogin.headers.get("set-cookie")).toContain("musicociel_session=");
  });

  it("lets admins delete a user password and restore access with a reset link", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-delete-password-"),
    );
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: cookie,
    };

    const created = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "member",
        password: "initial-password",
      }),
    });
    expect(created.status).toBe(201);
    const member = (await created.json()) as {
      id: string;
      hasPassword: boolean;
    };
    expect(member.hasPassword).toBe(true);

    const deleted = await fetch(
      `${baseUrl}/api/auth/users/${member.id}/password`,
      { method: "DELETE", headers: adminHeaders },
    );
    expect(deleted.status).toBe(200);
    expect((await deleted.json()) as { hasPassword: boolean }).toMatchObject({
      hasPassword: false,
    });

    const oldLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "member",
        password: "initial-password",
      }),
    });
    expect(oldLogin.status).toBe(401);

    const linkResponse = await fetch(
      `${baseUrl}/api/auth/users/${member.id}/reset-link`,
      { method: "POST", headers: adminHeaders },
    );
    expect(linkResponse.status).toBe(200);
    const link = (await linkResponse.json()) as { url: string };
    const token = new URL(link.url, baseUrl).searchParams.get("reset");
    expect(token).toBeTruthy();
    const reset = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password: "replacement-password" }),
    });
    expect(reset.status).toBe(200);
    const newLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "member",
        password: "replacement-password",
      }),
    });
    expect(newLogin.status).toBe(200);
  });

  it("reads secrets from files", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-secrets-"));
    directories.push(dataDir);
    const load = async (lines: string[]) => {
      await writeFile(join(dataDir, "config.yml"), lines.join("\n"));
      return loadServerConfig(dataDir);
    };
    const provider = (secret: string) => [
      "auth:",
      "  oidc:",
      "    - id: sso",
      "      issuer: https://sso.example.test",
      "      clientId: music",
      `      ${secret}`,
    ];
    await writeFile(join(dataDir, "oidc-secret"), "client-secret");
    const loaded = await load([
      "cookieSecretFile: cookie-key",
      ...provider("clientSecretFile: oidc-secret"),
    ]);
    expect(loaded.cookieSecretFile).toBe(join(dataDir, "cookie-key"));
    expect(loaded.auth.oidc[0]?.clientSecret).toBe("client-secret");

    await expect(load(provider("clientSecretFile: missing"))).rejects.toThrow(
      /clientSecretFile.*ENOENT/u,
    );
    await writeFile(join(dataDir, "empty"), "");
    await expect(load(provider("clientSecretFile: empty"))).rejects.toThrow(
      /is empty/u,
    );
  });

  it("signs sessions with the configured cookie secret file", async () => {
    const root = await mkdtemp(join(tmpdir(), "musicociel-cookie-file-"));
    directories.push(root);
    const start = (cookieSecretFile: string) =>
      startServer({
        dataDir: join(root, "data"),
        port: 0,
        host: "127.0.0.1",
        cookieSecretFile,
      });
    const cookieSecretFile = join(root, "cookie-key");
    await expect(start(cookieSecretFile)).rejects.toThrow(/ENOENT/u);
    await writeFile(cookieSecretFile, "ab".repeat(32));
    runningServers.push(await start(cookieSecretFile));
    await expect(
      readFile(join(root, "data", "auth", "cookie-secret")),
    ).rejects.toThrow(/ENOENT/u);
  });

  it("loads SMTP settings and reads the password from a file", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-smtp-config-"));
    directories.push(dataDir);
    const configPath = join(dataDir, "config.yml");
    await writeFile(
      configPath,
      [
        "smtp:",
        "  host: file-smtp.example.test",
        "  port: 2525",
        "  secure: false",
        "  requireTls: false",
        "  user: file-user",
        "  from: file@example.test",
        "  passwordFile: smtp-password",
      ].join("\n"),
    );
    await writeFile(join(dataDir, "smtp-password"), " file-password\n");
    expect((await loadServerConfig(dataDir)).smtp).toEqual({
      host: "file-smtp.example.test",
      port: 2525,
      secure: false,
      requireTls: false,
      user: "file-user",
      password: " file-password\n",
      from: "file@example.test",
    });
    const configText = await readFile(configPath, "utf8");
    await writeFile(
      configPath,
      configText.replace("requireTls: false", "requireTls: true"),
    );
    expect((await loadServerConfig(dataDir)).smtp?.requireTls).toBe(true);

    const emptyDataDir = join(dataDir, "without-public-url");
    const server = await startServer({
      dataDir: emptyDataDir,
      port: 0,
      host: "127.0.0.1",
      smtp: {
        host: "127.0.0.1",
        port: 2525,
        secure: false,
        from: "no-reply@example.test",
      },
      testMailer: makeTestMailer([]),
    } as Parameters<typeof startServer>[0]);
    runningServers.push(server);
    const response = await fetch(`http://127.0.0.1:${server.port}/api/config`);
    expect((await response.json()).mail).toBe(false);
    const { cookie } = await bootstrapAdmin(
      server,
      `http://127.0.0.1:${server.port}`,
    );
    const created = await fetch(
      `http://127.0.0.1:${server.port}/api/auth/users`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
        },
        body: JSON.stringify({
          username: "mail-unavailable",
          email: "mail-unavailable@example.test",
        }),
      },
    );
    expect(created.status).toBe(201);
    const user = (await created.json()) as { id: string };
    const resetEmail = await fetch(
      `http://127.0.0.1:${server.port}/api/auth/users/${user.id}/reset-email`,
      { method: "POST", headers: { Cookie: cookie } },
    );
    expect(resetEmail.status).toBe(409);
    expect(await resetEmail.json()).toEqual({
      error: "mail_not_configured",
    });
  });

  it("hides a synced managed library whose display name a --lib library uses", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-hidden-managed-"));
    directories.push(dataDir);
    const store = await createGitAdminStore(dataDir);
    await store.commit(
      [
        {
          path: "libraries/lib-hidden.json",
          content: JSON.stringify({
            id: "lib-hidden",
            name: "songs",
          }),
        },
      ],
      "Sync managed library",
    );
    const cliDir = await mkdtemp(join(tmpdir(), "musicociel-cli-songs-"));
    directories.push(cliDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { songs: cliDir },
      peer: { role: "local", id: "booth" },
    });
    runningServers.push(server);

    expect([...server.libraries.keys()]).toEqual(["songs"]);
    const libraries = (await fetch(
      `http://127.0.0.1:${server.port}/api/libraries`,
    ).then((response) => response.json())) as Array<{
      id: string;
      name: string;
    }>;
    expect(libraries).toEqual([
      expect.objectContaining({ id: "songs", name: "songs" }),
    ]);
  });

  it("adopts externally synced managed libraries before creating another", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-synced-create-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);

    const externalStore = await createGitAdminStore(dataDir);
    await externalStore.commit(
      [
        {
          path: "libraries/lib-synced.json",
          content: JSON.stringify({
            id: "lib-synced",
            name: "synced",
          }),
        },
      ],
      "Sync managed library",
    );

    const created = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "local" }),
    });
    expect(created.status).toBe(201);
    const { id: createdId } = (await created.json()) as { id: string };

    const libraries = (await fetch(`${baseUrl}/api/libraries`, {
      headers: { Cookie: cookie },
    }).then((response) => response.json())) as Array<{
      id: string;
      name: string;
    }>;
    expect(libraries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "lib-synced", name: "synced" }),
        expect.objectContaining({ id: createdId, name: "local" }),
      ]),
    );
    expect(await externalStore.read("libraries/lib-synced.json")).toContain(
      '"id": "lib-synced"',
    );
  });

  it("creates, protects, archives, and reuses managed libraries", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-managed-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    // Anonymous cannot create managed libraries (no implicit localhost admin)
    const forbidden = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "blocked", public: true }),
    });
    expect(forbidden.status).toBe(403);

    const { cookie } = await bootstrapAdmin(server, baseUrl);
    const headers = { "Content-Type": "application/json", Cookie: cookie };

    const invalidName = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "../outside", public: true }),
    });
    expect(invalidName.status).toBe(400);

    const created = await fetch(`${baseUrl}/api/libraries`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "worship" }),
    });
    expect(created.status).toBe(201);
    const createdLibrary = (await created.json()) as {
      id: string;
      name: string;
    };
    const libraryId = createdLibrary.id;
    expect(createdLibrary).toMatchObject({ name: "worship" });

    // Anonymous cannot see private managed library
    const anonList = (await fetch(`${baseUrl}/api/libraries`).then((r) =>
      r.json(),
    )) as Array<{ name: string }>;
    expect(anonList.map((l) => l.name)).toEqual(["choir"]);

    // Admin sees both
    const adminList = (await fetch(`${baseUrl}/api/libraries`, {
      headers: { Cookie: cookie },
    }).then((r) => r.json())) as Array<{ name: string }>;
    expect(adminList.map((l) => l.name).sort()).toEqual(["choir", "worship"]);

    const clashingRename = await fetch(
      `${baseUrl}/api/libraries/${encodeURIComponent(libraryId)}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "choir" }),
      },
    );
    expect(clashingRename.status).toBe(409);

    const renamed = await fetch(
      `${baseUrl}/api/libraries/${encodeURIComponent(libraryId)}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "worship-renamed" }),
      },
    );
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({
      id: libraryId,
      name: "worship-renamed",
    });

    const initialLocksResponse = await fetch(`${baseUrl}/api/auth/locks`, {
      headers: { Cookie: cookie },
    });
    expect(initialLocksResponse.status).toBe(200);
    const initialLocks = (await initialLocksResponse.json()) as {
      locks: Array<{
        id: string;
        scope?: string;
        role?: string;
        subject?: string;
      }>;
    };
    const defaultAnonymousLock = initialLocks.locks.find(
      (lock) =>
        lock.subject === "anonymous" &&
        lock.scope === "library:" &&
        lock.role === "viewer",
    );
    expect(defaultAnonymousLock).toBeDefined();
    const removeDefaultLock = await fetch(
      `${baseUrl}/api/auth/locks/${encodeURIComponent(defaultAnonymousLock!.id)}`,
      { method: "DELETE", headers: { Cookie: cookie } },
    );
    expect(removeDefaultLock.status).toBe(204);

    const anonymousViewer = await fetch(`${baseUrl}/api/auth/grants`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        subject: "anonymous",
        scope: `library:${libraryId}`,
        roles: ["viewer"],
      }),
    });
    expect(anonymousViewer.status).toBe(200);
    const publicList = (await fetch(`${baseUrl}/api/libraries`).then((r) =>
      r.json(),
    )) as Array<{ name: string }>;
    expect(publicList.map((l) => l.name).sort()).toEqual([
      "choir",
      "worship-renamed",
    ]);

    const lockResponse = await fetch(`${baseUrl}/api/auth/locks`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        scope: `library:${libraryId}`,
        subject: "anonymous",
      }),
    });
    expect(lockResponse.status).toBe(201);
    const { lock } = (await lockResponse.json()) as { lock: { id: string } };
    const lockedList = (await fetch(`${baseUrl}/api/libraries`).then((r) =>
      r.json(),
    )) as Array<{ name: string }>;
    expect(lockedList.map((l) => l.name)).toEqual(["choir"]);

    const unlockResponse = await fetch(
      `${baseUrl}/api/auth/locks/${encodeURIComponent(lock.id)}`,
      { method: "DELETE", headers: { Cookie: cookie } },
    );
    expect(unlockResponse.status).toBe(204);
    const unlockedList = (await fetch(`${baseUrl}/api/libraries`).then((r) =>
      r.json(),
    )) as Array<{ name: string; public: boolean }>;
    expect(unlockedList.map((l) => l.name).sort()).toEqual([
      "choir",
      "worship-renamed",
    ]);
    expect(unlockedList.find((l) => l.name === "worship-renamed")?.public).toBe(
      true,
    );

    const removeExactViewer = await fetch(`${baseUrl}/api/auth/grants`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        subject: "anonymous",
        scope: `library:${libraryId}`,
        roles: [],
      }),
    });
    expect(removeExactViewer.status).toBe(200);
    const privateAgain = (await fetch(`${baseUrl}/api/libraries`).then((r) =>
      r.json(),
    )) as Array<{ name: string; public: boolean }>;
    expect(privateAgain.map((l) => l.name)).toEqual(["choir"]);

    const classViewer = await fetch(`${baseUrl}/api/auth/grants`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        subject: "anonymous",
        scope: "library:",
        roles: ["viewer"],
      }),
    });
    expect(classViewer.status).toBe(200);
    const classPublicList = (await fetch(`${baseUrl}/api/libraries`).then((r) =>
      r.json(),
    )) as Array<{ name: string; public: boolean }>;
    expect(classPublicList.map((l) => l.name).sort()).toEqual([
      "choir",
      "worship-renamed",
    ]);
    expect(
      classPublicList.find((l) => l.name === "worship-renamed")?.public,
    ).toBe(true);

    const classLockResponse = await fetch(`${baseUrl}/api/auth/locks`, {
      method: "POST",
      headers,
      body: JSON.stringify({ scope: "library:", subject: "anonymous" }),
    });
    expect(classLockResponse.status).toBe(201);
    const { lock: classLock } = (await classLockResponse.json()) as {
      lock: { id: string };
    };
    const classLockedList = (await fetch(`${baseUrl}/api/libraries`).then((r) =>
      r.json(),
    )) as Array<{ name: string; public: boolean }>;
    expect(classLockedList.map((l) => l.name)).toEqual(["choir"]);
    await fetch(
      `${baseUrl}/api/auth/locks/${encodeURIComponent(classLock.id)}`,
      {
        method: "DELETE",
        headers: { Cookie: cookie },
      },
    );

    // Delete & archive
    const delRes = await fetch(
      `${baseUrl}/api/libraries/${encodeURIComponent(libraryId)}`,
      {
        method: "DELETE",
        headers: { Cookie: cookie },
      },
    );
    expect(delRes.status).toBe(204);
  });

  it("binds a bracketed IPv6 host while retaining its URL form", async (context) => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-ipv6-"));
    directories.push(dataDir);
    let server: RunningServer;
    try {
      server = await startServer({ dataDir, port: 0, host: "[::1]" });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAFNOSUPPORT" || code === "EADDRNOTAVAIL") {
        context.skip();
        return;
      }
      throw error;
    }
    runningServers.push(server);
    expect(server.host).toBe("[::1]");
    expect((await fetch(`http://[::1]:${server.port}/ui.json`)).status).toBe(
      200,
    );
  });

  it("advertises all interfaces only for wildcard bind addresses", () => {
    const interfaces = {
      eth0: [
        { address: "10.0.0.2", family: "IPv4", internal: false },
        { address: "192.168.1.12", family: "IPv4", internal: false },
      ],
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    } as unknown as ReturnType<typeof networkInterfaces>;

    expect(advertisedUrls("127.0.0.1", 8080, interfaces)).toEqual([
      "http://127.0.0.1:8080",
    ]);
    expect(advertisedUrls("0.0.0.0", 8080, interfaces)).toEqual([
      "http://10.0.0.2:8080",
      "http://192.168.1.12:8080",
    ]);
    expect(advertisedUrls("192.168.1.12", 8080, interfaces)).toEqual([
      "http://192.168.1.12:8080",
    ]);
  });

  it("prints a first-run bootstrap invite when 0 admins exist and supports --pair", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-cli-access-"));
    directories.push(dataDir);
    const args = [
      "--lib",
      `choir=${libraryPath}`,
      "--data",
      dataDir,
      "--host",
      "127.0.0.1",
      "--port",
      "0",
    ];
    const normalOutput: string[] = [];
    const normal = await runCli(args, (line) => normalOutput.push(line));
    runningServers.push(normal);
    expect(
      normalOutput.some((line) => line.startsWith("First-run admin bootstrap")),
    ).toBe(true);
    await normal.close();
    runningServers.splice(runningServers.indexOf(normal), 1);

    const pairOutput: string[] = [];
    const paired = await runCli([...args, "--pair=createSessions"], (line) =>
      pairOutput.push(line),
    );
    runningServers.push(paired);
    expect(pairOutput.some((line) => line.startsWith("Access invite: "))).toBe(
      true,
    );
  });

  it("validates CLI arguments and usage text", () => {
    expect(() => parseCliArgs(["--lib", "choir="])).toThrow();
    expect(() => parseCliArgs([""])).toThrow();
    expect(parseCliArgs(["--pair"]).pairRights).toEqual(["admin"]);
    expect(parseCliArgs(["--pair=createSessions"]).pairRights).toEqual([
      "createSessions",
    ]);
    expect(() => parseCliArgs(["--pair=unknown"])).toThrow();
    expect(parseCliArgs(["--trust-proxy"]).config.trustProxy).toBe(true);
    expect(() => parseCliArgs(["--ui", "ui.yml"])).toThrow(/Unknown option/u);
    expect(cliUsageText()).toContain("the server starts empty");
    expect(cliUsageText()).toContain("data/libraries/<id>");
  });

  it("loads camelCase server config and validates it strictly", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-config-proxy-"));
    directories.push(dataDir);
    const configPath = join(dataDir, "config.yml");

    await writeFile(configPath, "trustProxy: true\n");
    expect((await loadServerConfig(dataDir)).trustProxy).toBe(true);

    await writeFile(configPath, "trust_proxy: true\n");
    await expect(loadServerConfig(dataDir)).rejects.toThrow(
      /schema validation/u,
    );

    await writeFile(configPath, "ui: ui-override.yml\n");
    await expect(loadServerConfig(dataDir)).rejects.toThrow(
      /inline object.*under ui:/u,
    );

    await writeFile(
      configPath,
      "ui:\n  features:\n    sessions: false\n    browserLibraries: false\n",
    );
    expect((await loadServerConfig(dataDir)).ui).toEqual({
      features: { sessions: false, browserLibraries: false },
    });

    await writeFile(configPath, "ui:\n  features:\n    sessions: true\n");
    await expect(loadServerConfig(dataDir)).rejects.toThrow(
      /schema validation/u,
    );

    await writeFile(
      configPath,
      "smtp:\n  host: smtp.example.test\n  port: 25\n  from: test@example.test\n  password: inline-secret\n",
    );
    await expect(loadServerConfig(dataDir)).rejects.toThrow(
      /schema validation/u,
    );

    await writeFile(configPath, "unknownSetting: true\n");
    await expect(loadServerConfig(dataDir)).rejects.toThrow(
      /unknown property "unknownSetting"/u,
    );

    await writeFile(configPath, "\n");
    expect((await loadServerConfig(dataDir)).trustProxy).toBe(false);
  });

  it("returns 404 for missing static assets and file-like paths", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-static-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    for (const path of ["/", "/index.html"]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      const html = await response.text();
      const appAsset = html.match(/(?:href|src)="\.\/(_app\/[^"]+)"/)?.[1];
      expect(appAsset).toBeDefined();
      expect((await fetch(new URL(appAsset!, response.url))).status).toBe(200);
    }

    for (const path of [
      "/_app/immutable/chunks/doesnotexist.js",
      "/missing/not-found.json",
      "/server.json",
      "/join",
      "/lib/x/song/y",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(404);
    }
  });

  it("serves canonical auth pages and no legacy login or join routes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-ui-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    for (const path of [
      "/auth/login",
      "/auth/join",
      "/auth/account",
      "/auth/access",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(await response.text()).toContain("auth-ui-bootstrap");
    }
    for (const path of [
      "/auth/assets/auth-ui.js",
      "/auth/assets/auth-ui.css",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(200);
      expect((await response.text()).length).toBeGreaterThan(100);
    }
    const config = await fetch(`${baseUrl}/api/auth/ui/config`);
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ isAdmin: false, scopes: [] });
    for (const path of ["/login", "/join", "/auth/missing"]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect(response.status).toBe(404);
    }
  });

  it("bounds unauthenticated auth UI JSON request bodies", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-auth-ui-body-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const oversized = await new Promise<{
      status: number | undefined;
      body: string;
    }>((resolve, reject) => {
      const req = httpRequest(
        `${baseUrl}/api/auth/ui/join-info`,
        { method: "POST", headers: { "Content-Type": "application/json" } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
      req.on("error", reject);
      req.write(Buffer.alloc(17 * 1024, 0x20));
    });
    expect(oversized.status).toBe(413);
    expect(JSON.parse(oversized.body)).toEqual({ error: "body_too_large" });

    for (const path of [
      "/api/auth/ui/join-info",
      "/api/auth/ui/resolve-join",
    ]) {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
    }

    const valid = await fetch(`${baseUrl}/api/auth/ui/join-info`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "pass", secret: "x" }),
    });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({ valid: false });
  });

  it("compresses immutable static assets with content negotiation", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-compress-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const html = await (await fetch(`${baseUrl}/`)).text();
    const assetPath = html.match(
      /href="\.\/(_app\/immutable\/[^"]+\.js)"/,
    )?.[1];
    expect(assetPath).toBeDefined();
    const assetUrl = `${baseUrl}/${assetPath}`;
    const identity = await fetch(assetUrl, {
      headers: { "Accept-Encoding": "identity" },
    });
    expect(identity.status).toBe(200);
    expect(identity.headers.get("content-encoding")).toBeNull();
    const uncompressedLength = Number(identity.headers.get("content-length"));
    expect(uncompressedLength).toBeGreaterThan(512);

    const brotli = await fetch(assetUrl, {
      headers: { "Accept-Encoding": "gzip;q=0.5, br;q=1" },
    });
    expect(brotli.status).toBe(200);
    expect(brotli.headers.get("content-encoding")).toBe("br");
    expect(brotli.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(brotli.headers.get("vary")).toBe("Accept-Encoding");
    expect(Number(brotli.headers.get("content-length"))).toBeLessThan(
      uncompressedLength,
    );
    expect(await brotli.text()).toBe(await identity.text());

    const gzip = await fetch(assetUrl, {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(gzip.headers.get("content-encoding")).toBe("gzip");

    const cachedBrotli = await fetch(assetUrl, {
      headers: { "Accept-Encoding": "br" },
    });
    expect(cachedBrotli.headers.get("content-encoding")).toBe("br");
    expect(cachedBrotli.headers.get("content-length")).toBe(
      brotli.headers.get("content-length"),
    );

    const noCompression = await fetch(assetUrl, {
      headers: { "Accept-Encoding": "br;q=0, gzip;q=0" },
    });
    expect(noCompression.headers.get("content-encoding")).toBeNull();
  });

  it("serves generated ui.json and applies inline UI feature overrides", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-ui-config-"));
    directories.push(dataDir);
    const plainServer = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
    });
    runningServers.push(plainServer);
    const plainResponse = await fetch(
      `http://127.0.0.1:${plainServer.port}/ui.json`,
    );
    expect(plainResponse.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(plainResponse.headers.get("cache-control")).toBe("no-store");
    const plainConfig = JSON.parse(await plainResponse.text()) as {
      deployment: string;
      libraries: { index: string; base: string };
      features: { account: boolean; sessions: { urls: string[] } | false };
    };
    expect(plainConfig).toEqual({
      deployment: "server",
      libraries: { index: "/api/libraries", base: "/api/libraries/" },
      features: {
        account: true,
        sessions: { urls: [`http://127.0.0.1:${plainServer.port}`] },
        localFiles: true,
        browserLibraries: true,
        localSessions: true,
      },
    });
    expect(
      (await fetch(`http://127.0.0.1:${plainServer.port}/server.json`)).status,
    ).toBe(404);
    await plainServer.close();
    runningServers.splice(runningServers.indexOf(plainServer), 1);

    await writeFile(
      join(dataDir, "config.yml"),
      "ui:\n  features:\n    sessions: false\n",
    );
    const overridden = await runCli(
      ["--data", dataDir, "--host", "127.0.0.1", "--port", "0"],
      () => {},
    );
    runningServers.push(overridden);
    const overrideResponse = await fetch(
      `http://127.0.0.1:${overridden.port}/ui.json`,
    );
    const overrideConfig = JSON.parse(await overrideResponse.text()) as {
      deployment: string;
      libraries: { index: string; base: string };
      features: { account: boolean; sessions: false | { urls: string[] } };
    };
    expect(overrideConfig).toEqual({
      deployment: "server",
      libraries: { index: "/api/libraries", base: "/api/libraries/" },
      features: {
        account: true,
        sessions: false,
        localFiles: true,
        browserLibraries: true,
        localSessions: true,
      },
    });
  });

  it("opens multiple configured libraries at startup", async () => {
    const firstPath = await createLibrary();
    const secondPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-multi-library-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { first: firstPath, second: secondPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    for (const name of ["first", "second"]) {
      const response = await fetch(
        `${baseUrl}/api/libraries/${name}/files/song.cho`,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Test Song");
    }
  });

  it("serves read APIs, protects edits, commits song updates, and creates live rooms", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-api-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const uiConfig = JSON.parse(
      await fetch(`${baseUrl}/ui.json`).then((response) => response.text()),
    ) as {
      features: { account: boolean; sessions: { urls: string[] } };
    };
    expect(uiConfig.features.account).toBe(true);
    expect(uiConfig.features.sessions.urls).toContain(baseUrl);

    // Anonymous cannot edit
    const anonPut = await fetch(
      `${baseUrl}/api/libraries/choir/files/new.cho`,
      {
        method: "PUT",
        body: "{title: New}\nHello\n",
      },
    );
    expect(anonPut.status).toBe(403);

    const { cookie } = await bootstrapAdmin(server, baseUrl);
    const putRes = await fetch(`${baseUrl}/api/libraries/choir/files/new.cho`, {
      method: "PUT",
      headers: { Cookie: cookie },
      body: "{title: New}\nHello\n",
    });
    expect(putRes.status).toBe(200);
    expect(await readFile(join(libraryPath, "new.cho"), "utf8")).toContain(
      "New",
    );

    // Reject directory PUT/DELETE
    await mkdir(join(libraryPath, "subdir"), { recursive: true });
    const dirPut = await fetch(`${baseUrl}/api/libraries/choir/files/subdir`, {
      method: "PUT",
      headers: { Cookie: cookie },
      body: "nope",
    });
    expect(dirPut.status).toBe(409);

    // Live room creation over WebSocket with signed session cookie
    const ws = await connectCookieSocket(server.port, cookie);
    const createdPromise = nextSocketMessage(ws, "created");
    ws.send(JSON.stringify({ type: "create", name: "Admin", title: "Sunday" }));
    const created = await createdPromise;
    expect(typeof created.room).toBe("string");
    ws.close();
  });

  it("uses verified e-mail addresses for API Git commit authors", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-commit-author-"));
    directories.push(dataDir);
    const messages: MailMessage[] = [];
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      publicUrl: "https://musicociel.example",
      smtp: {
        host: "127.0.0.1",
        port: 2525,
        secure: false,
        from: "Musicociel <no-reply@example.test>",
      },
      testMailer: makeTestMailer(messages),
      libraries: { choir: libraryPath },
    } as Parameters<typeof startServer>[0]);
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie: adminCookie } = await bootstrapAdmin(server, baseUrl);
    const adminHeaders = {
      "Content-Type": "application/json",
      Cookie: adminCookie,
    };

    const created = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "commit-author",
        name: "Commit Author",
        email: "author@example.test",
        password: "author-password-123",
      }),
    });
    expect(created.status).toBe(201);
    const user = (await created.json()) as { id: string };
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    const verifyToken = tokenFromMail(messages[0]!, "verify");

    const grant = await fetch(`${baseUrl}/api/auth/grants`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        subject: `user:${user.id}`,
        scope: "library:choir",
        roles: ["editor"],
      }),
    });
    expect(grant.status).toBe(200);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "commit-author",
        password: "author-password-123",
      }),
    });
    expect(login.status).toBe(200);
    const userCookie = login.headers.get("set-cookie")?.split(";")[0];
    expect(userCookie).toBeTruthy();

    const unverifiedCommit = await fetch(
      `${baseUrl}/api/libraries/choir/files/unverified.cho`,
      {
        method: "PUT",
        headers: { Cookie: userCookie! },
        body: "{title: Unverified}\nHello\n",
      },
    );
    expect(unverifiedCommit.status).toBe(200);
    const authorEmail = () =>
      execFileSync("git", ["-C", libraryPath, "log", "-1", "--format=%ae"], {
        encoding: "utf8",
      }).trim();
    expect(authorEmail()).toBe(`${user.id}@musicociel.invalid`);

    const verified = await fetch(`${baseUrl}/api/auth/email/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: verifyToken }),
    });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ ok: true });

    const verifiedCommit = await fetch(
      `${baseUrl}/api/libraries/choir/files/verified.cho`,
      {
        method: "PUT",
        headers: { Cookie: userCookie! },
        body: "{title: Verified}\nHello\n",
      },
    );
    expect(verifiedCommit.status).toBe(200);
    expect(authorEmail()).toBe("author@example.test");
  });

  it("rejects cross-origin mutations and WebSocket upgrades", async () => {
    const libraryPath = await createLibrary();
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-cors-"));
    directories.push(dataDir);
    const server = await startServer({
      dataDir,
      port: 0,
      host: "127.0.0.1",
      libraries: { choir: libraryPath },
    });
    runningServers.push(server);
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const { cookie } = await bootstrapAdmin(server, baseUrl);

    const res = await fetch(`${baseUrl}/api/libraries/choir/files/song.cho`, {
      method: "PUT",
      headers: {
        Cookie: cookie,
        Origin: "https://evil.example",
      },
      body: "hacked",
    });
    expect(res.status).toBe(403);
  });

  it("repins only entries matching the library, path, and old commit", () => {
    const oldCommit = "a".repeat(40);
    const newCommit = "b".repeat(40);
    const plan = [
      { id: "1", title: "A", library: "a", path: "s.cho", commit: oldCommit },
      {
        id: "2",
        title: "B",
        library: "a",
        path: "other.cho",
        commit: oldCommit,
      },
    ];
    const updated = applyPlanRefresh(plan, [
      {
        entryId: "1",
        library: "a",
        path: "s.cho",
        oldCommit,
        newCommit,
      },
    ]);
    expect(updated?.[0]?.commit).toBe(newCommit);
    expect(updated?.[1]?.commit).toBe(oldCommit);
  });
});
