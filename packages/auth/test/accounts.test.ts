import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearSessionCookieHeader,
  createAccountStore,
  createDeviceAuth,
  createOidcManager,
  hashPassword,
  patFromAuthHeader,
  sanitizeReturnTo,
  sessionCookieHeader,
  sessionTokenFromCookie,
  verifyPasswordHash,
} from "../src/server.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musicociel-auth-accounts-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("local accounts, sessions, and PATs", () => {
  it("hashes and verifies passwords with scrypt and enforces minimum length", async () => {
    await expect(hashPassword("short")).rejects.toThrow(/at least 8/);
    const hash = await hashPassword("correct-horse-battery");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPasswordHash("correct-horse-battery", hash)).toBe(true);
    expect(await verifyPasswordHash("wrong-password", hash)).toBe(false);
    expect(await verifyPasswordHash("anything", "bad-format")).toBe(false);
  });

  it("manages local users, sessions, password changes, and disabling", async () => {
    const dir = await makeTempDir();
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const store = await createAccountStore(dir, { now: () => clock });

    expect(store.hasLocalUsers()).toBe(false);
    const alice = await store.createUser({
      id: "Alice",
      name: "Alice Martin",
      email: "alice@example.com",
      password: "secret-password-1",
      groups: ["choir", "admins"],
    });
    expect(alice.id).toBe("alice");
    expect(alice.groups).toEqual(["choir", "admins"]);
    expect(store.hasLocalUsers()).toBe(true);

    const verified = await store.verifyLocalCredentials(
      "alice",
      "secret-password-1",
    );
    expect(verified?.id).toBe("alice");
    expect(verified?.groups).toEqual(["choir", "admins"]);
    expect(
      await store.verifyLocalCredentials("alice", "wrong-password"),
    ).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("nobody", "secret-password-1"),
    ).toBeUndefined();

    const session = await store.createSession(verified!, "local", 60_000);
    const resolved = await store.resolveSession(session.token);
    expect(resolved?.id).toBe("alice");

    // Updating groups reflects live on existing local sessions.
    await store.updateUser("alice", { groups: ["band"] });
    expect((await store.resolveSession(session.token))?.groups).toEqual([
      "band",
    ]);

    // Changing password invalidates existing sessions.
    await store.setPassword("alice", "new-password-2");
    expect(await store.resolveSession(session.token)).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("alice", "new-password-2"),
    ).toBeDefined();

    // Disabling user blocks login and invalidates sessions.
    const session2 = await store.createSession(verified!, "local", 60_000);
    await store.updateUser("alice", { disabled: true });
    expect(await store.resolveSession(session2.token)).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("alice", "new-password-2"),
    ).toBeUndefined();

    // Session expiry works.
    await store.updateUser("alice", { disabled: false });
    const session3 = await store.createSession(verified!, "local", 1_000);
    clock += 2_000;
    expect(await store.resolveSession(session3.token)).toBeUndefined();
  });

  it("parses session cookies and PAT auth headers (Bearer and Basic)", () => {
    const cookie = sessionCookieHeader("tok-123", { secure: true });
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(sessionTokenFromCookie(cookie.split(";")[0])).toBe("tok-123");
    expect(clearSessionCookieHeader({ secure: true })).toContain("Max-Age=0");

    expect(patFromAuthHeader("Bearer mcpat_abc123")).toBe("mcpat_abc123");
    expect(patFromAuthHeader("Bearer not_a_pat")).toBeUndefined();
    const basic = Buffer.from("alice:mcpat_gitsecret").toString("base64");
    expect(patFromAuthHeader(`Basic ${basic}`)).toBe("mcpat_gitsecret");
    const badBasic = Buffer.from("alice:plainpassword").toString("base64");
    expect(patFromAuthHeader(`Basic ${badBasic}`)).toBeUndefined();
  });

  it("intersects scoped PAT rights with the user's effective rights", async () => {
    const dir = await makeTempDir();
    const accounts = await createAccountStore(dir);
    const auth = await createDeviceAuth({
      dataDir: dir,
      expandRights: (scope, direct, get) => {
        const result = new Set(direct);
        if (scope.startsWith("library:")) {
          if (result.has("admin")) result.add("edit");
          if (result.has("edit")) result.add("view");
          if (get("server").has("admin")) {
            result.add("admin");
            result.add("edit");
            result.add("view");
          }
        }
        return result;
      },
    });
    const alice = await accounts.createUser({
      id: "alice",
      password: "password-1234",
      groups: ["admins"],
    });
    await auth.seedAdmins(["user:alice"]);

    const { token: scopedToken } = await accounts.createPat({
      user: { id: alice.id, name: alice.name, groups: alice.groups },
      label: "CI sync for hymns",
      scopes: [{ scope: "library:hymns", rights: ["edit"] }],
    });
    const resolved = await accounts.resolvePat(scopedToken);
    expect(resolved).toBeDefined();

    const patPrincipal = {
      user: resolved!.user,
      patScopes: resolved!.pat.scopes,
    };
    expect(auth.has(patPrincipal, "library:hymns", "edit")).toBe(true);
    expect(auth.has(patPrincipal, "library:hymns", "view")).toBe(true);
    expect(auth.has(patPrincipal, "library:hymns", "admin")).toBe(false);
    expect(auth.has(patPrincipal, "library:other", "view")).toBe(false);
    expect(auth.has(patPrincipal, "server", "admin")).toBe(false);

    // Revoking PAT invalidates it immediately.
    expect(await accounts.revokePat(resolved!.pat.id, "bob")).toBe(false);
    expect(await accounts.revokePat(resolved!.pat.id, "alice")).toBe(true);
    expect(await accounts.resolvePat(scopedToken)).toBeUndefined();
  });
});

describe("OIDC confidential client with PKCE and JWKS verification", () => {
  function signJwt(
    header: Record<string, unknown>,
    payload: Record<string, unknown>,
    privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
    alg: "RSA-SHA256" | "SHA256",
  ): string {
    const h = Buffer.from(JSON.stringify(header)).toString("base64url");
    const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signer = createSign(alg);
    signer.update(`${h}.${p}`);
    const sig =
      alg === "SHA256"
        ? signer.sign({ key: privateKey, dsaEncoding: "ieee-p1363" })
        : signer.sign(privateKey);
    return `${h}.${p}.${sig.toString("base64url")}`;
  }

  it("completes discovery, PKCE, state cookie validation, RSA JWKS verification, and claim mapping", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const publicJwk = {
      ...publicKey.export({ format: "jwk" }),
      kid: "key-1",
      use: "sig",
      alg: "RS256",
    };

    const issuer = "https://auth.example.test";
    let capturedNonce = "";
    let capturedChallenge = "";
    let tokenExchangeHeaders: Record<string, string> = {};
    let tokenExchangeBody = "";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(
          JSON.stringify({
            issuer,
            authorization_endpoint: `${issuer}/api/oidc/authorization`,
            token_endpoint: `${issuer}/api/oidc/token`,
            userinfo_endpoint: `${issuer}/api/oidc/userinfo`,
            jwks_uri: `${issuer}/jwks.json`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${issuer}/jwks.json`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === `${issuer}/api/oidc/token`) {
        tokenExchangeHeaders = Object.fromEntries(
          Object.entries(
            (init?.headers as Record<string, string> | undefined) ?? {},
          ),
        );
        tokenExchangeBody = String(init?.body ?? "");
        const idToken = signJwt(
          { alg: "RS256", kid: "key-1", typ: "JWT" },
          {
            iss: issuer,
            sub: "sub-alice",
            aud: "musicociel-client",
            exp: Math.floor(Date.now() / 1000) + 300,
            nonce: capturedNonce,
            preferred_username: "alice",
            name: "Alice Authelia",
            email: "alice@example.test",
            groups: ["admins", "choir"],
          },
          privateKey,
          "RSA-SHA256",
        );
        return new Response(
          JSON.stringify({ id_token: idToken, access_token: "at-123" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const oidc = createOidcManager(
      [
        {
          id: "authelia",
          name: "Authelia",
          issuer,
          clientId: "musicociel-client",
          clientSecret: "super-secret",
        },
      ],
      { fetchImpl: mockFetch },
    );

    expect(oidc.listProviders()).toEqual([
      { id: "authelia", name: "Authelia" },
    ]);
    expect(sanitizeReturnTo("/access")).toBe("/access");
    expect(sanitizeReturnTo("//evil.com")).toBe("/");
    expect(sanitizeReturnTo("https://evil.com")).toBe("/");

    const started = await oidc.startLogin({
      providerId: "authelia",
      redirectUri: "https://music.example.test/auth/callback",
      returnTo: "/join",
      secureCookie: true,
    });
    const authUrl = new URL(started.authorizationUrl);
    capturedNonce = authUrl.searchParams.get("nonce") ?? "";
    capturedChallenge = authUrl.searchParams.get("code_challenge") ?? "";
    const state = authUrl.searchParams.get("state") ?? "";
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(capturedChallenge.length).toBeGreaterThan(20);
    expect(started.stateCookie).toContain("Secure");

    // Rejects mismatched or missing state cookie (login CSRF protection).
    await expect(
      oidc.handleCallback({
        code: "code-1",
        state,
        cookieHeader: "musicociel_oidc_state=wrong",
      }),
    ).rejects.toThrow(/Invalid or expired OIDC login state/);

    // Start again for valid callback.
    const started2 = await oidc.startLogin({
      providerId: "authelia",
      redirectUri: "https://music.example.test/auth/callback",
      returnTo: "/access",
    });
    const authUrl2 = new URL(started2.authorizationUrl);
    capturedNonce = authUrl2.searchParams.get("nonce") ?? "";
    const state2 = authUrl2.searchParams.get("state") ?? "";

    const result = await oidc.handleCallback({
      code: "code-2",
      state: state2,
      cookieHeader: started2.stateCookie.split(";")[0],
    });
    expect(tokenExchangeHeaders.Authorization).toMatch(/^Basic /);
    expect(tokenExchangeBody).toContain("code_verifier=");
    expect(result.returnTo).toBe("/access");
    expect(result.user).toEqual({
      id: "alice",
      name: "Alice Authelia",
      email: "alice@example.test",
      groups: ["admins", "choir"],
      provider: "authelia",
    });
  });
});
