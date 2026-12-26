import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseCliArgs,
  runUsersCli,
  startServer,
  type RunningServer,
} from "../src/server/start.js";

const tempDirs: string[] = [];
const runningServers: RunningServer[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musicociel-accounts-e2e-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const server = runningServers.pop();
    if (server) await server.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function extractCookie(setCookies: string[], name: string): string | undefined {
  for (const header of setCookies) {
    const first = header.split(";")[0]?.trim() ?? "";
    if (first.startsWith(`${name}=`)) return first;
  }
  return undefined;
}

describe("local accounts, OIDC, PATs, config.yml, and users CLI", () => {
  it("parses --public-url and loads config.yml", async () => {
    const parsed = parseCliArgs([
      "--public-url",
      "https://music.example.org/",
      "--admin",
      "user:alice",
    ]);
    expect(parsed.config.publicUrl).toBe("https://music.example.org");
    expect(parsed.config.admins).toEqual(["user:alice"]);

    const dir = await makeTempDir();
    await writeFile(
      join(dir, "config.yml"),
      [
        "publicUrl: https://choir.example.org",
        "admins:",
        "  - group:admins",
        "auth:",
        "  allowLocalSignup: false",
      ].join("\n"),
      "utf8",
    );
    const server = await startServer({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
    });
    runningServers.push(server);
    expect(server.bootstrapLink).toBeUndefined();
    const serverJson = (await (
      await fetch(`http://127.0.0.1:${String(server.port)}/server.json`)
    ).json()) as { urls: string[] };
    expect(serverJson.urls).toEqual(["https://choir.example.org"]);
  });

  it("manages local users via CLI, authenticates via session cookie, enforces CSRF, and supports scoped PATs", async () => {
    const dir = await makeTempDir();
    const lines: string[] = [];
    const errors: string[] = [];
    const io = {
      write: (l: string) => lines.push(l),
      error: (l: string) => errors.push(l),
    };

    expect(
      await runUsersCli(
        [
          "add",
          "alice",
          "--name",
          "Alice Admin",
          "--password",
          "super-secret-1",
          "--admin",
          "--data",
          dir,
        ],
        dir,
        io,
      ),
    ).toBe(0);
    expect(await runUsersCli(["list", "--data", dir], dir, io)).toBe(0);
    expect(lines.some((l) => l.includes("local:alice"))).toBe(true);
    expect(lines.some((l) => l.includes("server:admin"))).toBe(true);

    const server = await startServer({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
    });
    runningServers.push(server);
    const base = `http://127.0.0.1:${String(server.port)}`;

    // Local login sets HttpOnly SameSite=Lax session cookie.
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "super-secret-1" }),
    });
    expect(loginRes.status).toBe(200);
    const setCookies = loginRes.headers.getSetCookie();
    const sessionCookie = extractCookie(setCookies, "musicociel_session");
    expect(sessionCookie).toBeDefined();
    expect(setCookies.join(" ")).toContain("HttpOnly");
    expect(setCookies.join(" ")).toContain("SameSite=Lax");

    // Signed-in session has server:admin rights via /api/config.
    const configRes = await fetch(`${base}/api/config`, {
      headers: { Cookie: sessionCookie! },
    });
    const cfg = (await configRes.json()) as {
      user?: { id: string; name: string; localUsername?: string };
      superuser: boolean;
      auth: { hasLocalAccounts: boolean };
    };
    expect(cfg.user?.localUsername).toBe("alice");
    expect(cfg.superuser).toBe(true);
    expect(cfg.auth.hasLocalAccounts).toBe(true);

    // Cross-site mutation with session cookie is blocked (CSRF protection).
    const csrfRes = await fetch(`${base}/api/auth/tokens`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie!,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ label: "Evil" }),
    });
    expect(csrfRes.status).toBe(403);

    // Create a library as Alice.
    const libRes = await fetch(`${base}/api/libraries`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie!,
      },
      body: JSON.stringify({ name: "hymns", public: false }),
    });
    expect(libRes.status).toBe(201);

    // Create a scoped PAT limited to library:hymns view only.
    const patRes = await fetch(`${base}/api/auth/tokens`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie!,
      },
      body: JSON.stringify({
        label: "Git read-only",
        scopes: [{ scope: "library:hymns", rights: ["view"] }],
      }),
    });
    expect(patRes.status).toBe(201);
    const { token: patToken, pat } = (await patRes.json()) as {
      token: string;
      pat: { id: string };
    };
    expect(patToken.startsWith("mcpat_")).toBe(true);

    // PAT works via HTTP Basic password and respects scope intersection.
    const basicHeader = `Basic ${Buffer.from(`alice:${patToken}`).toString("base64")}`;
    const patCfg = (await (
      await fetch(`${base}/api/config`, {
        headers: { Authorization: basicHeader },
      })
    ).json()) as {
      user?: { id: string };
      superuser: boolean;
      rights: { libraries: Record<string, string[]> };
    };
    expect(patCfg.user?.id).toBe(cfg.user?.id);
    expect(patCfg.superuser).toBe(false);
    expect(patCfg.rights.libraries.hymns).toEqual(["view"]);

    // Forged cookies are immediately rejected without trusting their value.
    const forgedCfg = (await (
      await fetch(`${base}/api/config`, {
        headers: {
          Cookie:
            "musicociel_session=forged-token; musicociel_device=forged-device",
        },
      })
    ).json()) as { user?: unknown; device?: unknown };
    expect(forgedCfg.user).toBeUndefined();
    expect(forgedCfg.device).toBeUndefined();

    // Unscoped admin PAT still cannot mutate auth state (links/groups/users).
    const unscopedPatRes = await fetch(`${base}/api/auth/tokens`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie!,
      },
      body: JSON.stringify({ label: "Unscoped admin PAT" }),
    });
    expect(unscopedPatRes.status).toBe(201);
    const { token: unscopedToken } = (await unscopedPatRes.json()) as {
      token: string;
    };
    const patGroupMutation = await fetch(`${base}/api/auth/groups`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${unscopedToken}`,
      },
      body: JSON.stringify({ name: "Sneaky" }),
    });
    expect(patGroupMutation.status).toBe(403);
    const patLinkMutation = await fetch(`${base}/api/auth/links`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${unscopedToken}`,
      },
      body: JSON.stringify({
        grants: [{ scope: "library:hymns", rights: ["view"] }],
      }),
    });
    expect(patLinkMutation.status).toBe(403);

    // Revoke PAT and verify it stops working.
    const revokeRes = await fetch(`${base}/api/auth/tokens/${pat.id}`, {
      method: "DELETE",
      headers: { Cookie: sessionCookie! },
    });
    expect(revokeRes.status).toBe(200);
    const afterRevoke = (await (
      await fetch(`${base}/api/config`, {
        headers: { Authorization: basicHeader },
      })
    ).json()) as { user?: { id: string } };
    expect(afterRevoke.user).toBeUndefined();

    // Signup disabled by default, but allowed via an invite link granting server:localSignup.
    const blockedSignup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });
    expect(blockedSignup.status).toBe(403);

    const inviteRes = await fetch(`${base}/api/auth/links`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie!,
      },
      body: JSON.stringify({
        label: "Band invite",
        target: "user",
        grants: [
          { scope: "server", rights: ["localSignup"] },
          { scope: "library:hymns", rights: ["view"] },
        ],
      }),
    });
    expect(inviteRes.status).toBe(201);
    const { secret: inviteSecret } = (await inviteRes.json()) as {
      secret: string;
    };

    const allowedSignup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "bob",
        name: "Bob Singer",
        password: "bob-password-1",
        inviteSecret,
      }),
    });
    expect(allowedSignup.status).toBe(201);
    const { user: bobUser } = (await allowedSignup.json()) as {
      user: { id: string };
    };
    const bobCookie = allowedSignup.headers.get("set-cookie")?.split(";")[0];
    expect(bobCookie).toBeTruthy();

    // Non-server:admin cannot grant server:localSignup on a link or to a device.
    const libAdminGrant = await fetch(
      `${base}/api/auth/users/${encodeURIComponent(bobUser.id)}/grants`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: sessionCookie!,
        },
        body: JSON.stringify({ scope: "library:hymns", add: ["admin"] }),
      },
    );
    expect(libAdminGrant.status).toBe(200);

    const bobLinkAttempt = await fetch(`${base}/api/auth/links`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: bobCookie! },
      body: JSON.stringify({
        label: "Unauthorized signup invite",
        target: "user",
        grants: [
          { scope: "server", rights: ["localSignup"] },
          { scope: "library:hymns", rights: ["view"] },
        ],
      }),
    });
    expect(bobLinkAttempt.status).toBe(403);

    const devRes = await fetch(`${base}/api/auth/device`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Phone" }),
    });
    expect(devRes.status).toBe(201);
    const { device: phoneDevice, token: phoneToken } =
      (await devRes.json()) as {
        device: { id: string };
        token: string;
      };

    const bobDeviceGrantAttempt = await fetch(
      `${base}/api/auth/devices/${encodeURIComponent(phoneDevice.id)}/grants`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: bobCookie! },
        body: JSON.stringify({ scope: "server", add: ["localSignup"] }),
      },
    );
    expect(bobDeviceGrantAttempt.status).toBe(403);

    // server:admin can grant server:localSignup to a device, enabling signup for it.
    const adminDeviceGrant = await fetch(
      `${base}/api/auth/devices/${encodeURIComponent(phoneDevice.id)}/grants`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: sessionCookie! },
        body: JSON.stringify({ scope: "server", add: ["localSignup"] }),
      },
    );
    expect(adminDeviceGrant.status).toBe(204);

    const deviceSignup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${phoneToken}`,
      },
      body: JSON.stringify({
        username: "carol",
        password: "carol-password-1",
      }),
    });
    expect(deviceSignup.status).toBe(201);

    // Deleting non-admin Carol succeeds.
    const deleteCarol = await fetch(`${base}/api/auth/users/carol`, {
      method: "DELETE",
      headers: { Cookie: sessionCookie! },
    });
    expect(deleteCarol.status).toBe(200);

    // Deleting the last server admin is blocked (Invariant I5).
    const deleteAlice = await fetch(
      `${base}/api/auth/users/${encodeURIComponent(cfg.user!.id)}`,
      {
        method: "DELETE",
        headers: { Cookie: sessionCookie! },
      },
    );
    expect(deleteAlice.status).toBe(409);

    // Deleting non-admin Bob succeeds.
    const deleteBob = await fetch(
      `${base}/api/auth/users/${encodeURIComponent(bobUser.id)}`,
      {
        method: "DELETE",
        headers: { Cookie: sessionCookie! },
      },
    );
    expect(deleteBob.status).toBe(200);
  });

  it("completes OIDC login and maps Authelia groups to server:admin", async () => {
    const dir = await makeTempDir();
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const publicJwk = {
      ...publicKey.export({ format: "jwk" }),
      kid: "k1",
      use: "sig",
      alg: "RS256",
    };
    const issuer = "https://auth.example.test";
    let expectedNonce = "";

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(
          JSON.stringify({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${issuer}/jwks`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === `${issuer}/token`) {
        const h = Buffer.from(
          JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }),
        ).toString("base64url");
        const p = Buffer.from(
          JSON.stringify({
            iss: issuer,
            sub: "sub-carol",
            aud: "mc",
            exp: Math.floor(Date.now() / 1000) + 300,
            nonce: expectedNonce,
            preferred_username: "carol",
            name: "Carol OIDC",
            groups: ["musicociel-admins"],
          }),
        ).toString("base64url");
        const signer = createSign("RSA-SHA256");
        signer.update(`${h}.${p}`);
        const sig = signer.sign(privateKey).toString("base64url");
        return new Response(JSON.stringify({ id_token: `${h}.${p}.${sig}` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const server = await startServer({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      admins: ["group:oidc:authelia:musicociel-admins"],
      oidcProviders: [
        {
          id: "authelia",
          name: "Authelia",
          issuer,
          clientId: "mc",
          clientSecret: "s3cr3t",
        },
      ],
      oidcFetch: mockFetch,
    });
    runningServers.push(server);
    const base = `http://127.0.0.1:${String(server.port)}`;

    const startRes = await fetch(
      `${base}/auth/login?provider=authelia&returnTo=/devices`,
      { redirect: "manual" },
    );
    expect(startRes.status).toBe(302);
    const authUrl = new URL(startRes.headers.get("location")!);
    expectedNonce = authUrl.searchParams.get("nonce")!;
    const state = authUrl.searchParams.get("state")!;
    const stateCookie = extractCookie(
      startRes.headers.getSetCookie(),
      "musicociel_oidc_state",
    );
    expect(stateCookie).toBeDefined();

    const cbRes = await fetch(
      `${base}/auth/callback?code=ok-code&state=${encodeURIComponent(state)}`,
      {
        redirect: "manual",
        headers: { Cookie: stateCookie! },
      },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/devices");
    const sessionCookie = extractCookie(
      cbRes.headers.getSetCookie(),
      "musicociel_session",
    );
    expect(sessionCookie).toBeDefined();

    const cfg = (await (
      await fetch(`${base}/api/config`, {
        headers: { Cookie: sessionCookie! },
      })
    ).json()) as {
      user?: {
        id: string;
        name: string;
        groups: string[];
        identities?: Array<{
          provider: string;
          subject: string;
          username?: string;
        }>;
      };
      superuser: boolean;
    };
    expect(cfg.user?.name).toBe("Carol OIDC");
    expect(cfg.user?.identities).toMatchObject([
      { provider: "authelia", subject: "sub-carol", username: "carol" },
    ]);
    expect(cfg.user?.groups).toEqual(["oidc:authelia:musicociel-admins"]);
    expect(cfg.superuser).toBe(true);
  });
});
