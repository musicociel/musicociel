import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { oidcGroupId, userSubject } from "../src/index.js";
import {
  clearSessionCookieHeader,
  createAccountStore,
  createCookieSigner,
  createDirFileStore,
  createAuth,
  createOidcManager,
  hashPassword,
  patFromAuthHeader,
  sessionCookieHeader,
  sessionTokenFromCookie,
  verifyPasswordHash,
} from "../src/server.js";
import { safeSameOriginUrl } from "../src/return-to.js";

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

  it("enforces configurable password length and complexity policy", async () => {
    const policy = {
      minLength: 12,
      requireLowercase: true,
      requireUppercase: true,
      requireDigit: true,
      requireSymbol: true,
    };
    await expect(hashPassword("short", policy)).rejects.toThrow(/at least 12/);
    await expect(hashPassword("alllowercase1!", policy)).rejects.toThrow(
      /uppercase/,
    );
    await expect(hashPassword("ALLUPPERCASE1!", policy)).rejects.toThrow(
      /lowercase/,
    );
    await expect(hashPassword("NoDigitsHere!", policy)).rejects.toThrow(
      /digit/,
    );
    await expect(hashPassword("NoSymbols123", policy)).rejects.toThrow(
      /symbol/,
    );
    await expect(hashPassword("StrongPassword1!", policy)).resolves.toMatch(
      /^scrypt\$/u,
    );

    const dir = await makeTempDir();
    const store = await createAccountStore(dir, {
      passwordPolicy: () => policy,
    });
    await expect(
      store.createUser({ username: "alice", password: "weak" }),
    ).rejects.toThrow(/at least 12/);
    await expect(
      store.createUser({ username: "alice", password: "StrongPassword1!" }),
    ).resolves.toMatchObject({ localUsername: "alice" });
    expect(store.passwordMeetsPolicy("weak")).toBe(false);
    expect(store.passwordMeetsPolicy("StrongPassword1!")).toBe(true);
  });

  it("clears a user password and invalidates existing sessions", async () => {
    const dir = await makeTempDir();
    const store = await createAccountStore(dir);
    const alice = await store.createUser({
      username: "alice",
      password: "secret-password-1",
    });
    const session = await store.createSession(
      { ...alice, groups: [] },
      "local",
    );

    expect(store.hasLocalPassword(alice.id)).toBe(true);
    await expect(store.clearPassword(alice.id)).resolves.toBe(true);
    expect(store.hasLocalPassword(alice.id)).toBe(false);
    expect(await store.resolveSession(session.token)).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("alice", "secret-password-1"),
    ).toBeUndefined();
    await expect(store.clearPassword(alice.id)).resolves.toBe(false);
  });

  it("manages local users, sessions, password changes, and disabling", async () => {
    const dir = await makeTempDir();
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const store = await createAccountStore(dir, { now: () => clock });

    expect(store.hasLocalUsers()).toBe(false);
    const alice = await store.createUser({
      username: "Alice",
      name: "Alice Martin",
      email: "alice@example.com",
      password: "secret-password-1",
    });
    expect(alice.localUsername).toBe("alice");
    expect(alice.id).toBeTruthy();
    expect(store.hasLocalUsers()).toBe(true);

    const verified = await store.verifyLocalCredentials(
      "alice",
      "secret-password-1",
    );
    expect(verified?.id).toBe(alice.id);
    expect(verified?.localUsername).toBe("alice");
    expect(
      await store.verifyLocalCredentials("alice", "wrong-password"),
    ).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("nobody", "secret-password-1"),
    ).toBeUndefined();

    const session = await store.createSession(verified!, "local", 60_000);
    const resolved = await store.resolveSession(session.token);
    expect(resolved?.id).toBe(alice.id);

    // Changing password invalidates existing sessions.
    await store.setPassword(alice.id, "new-password-2");
    expect(await store.resolveSession(session.token)).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("alice", "new-password-2"),
    ).toBeDefined();

    // Disabling user blocks login and invalidates sessions.
    const session2 = await store.createSession(verified!, "local", 60_000);
    await store.updateUser(alice.id, { disabled: true });
    expect(await store.resolveSession(session2.token)).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("alice", "new-password-2"),
    ).toBeUndefined();

    // Session expiry works.
    await store.updateUser(alice.id, { disabled: false });
    const session3 = await store.createSession(verified!, "local", 1_000);
    clock += 2_000;
    expect(await store.resolveSession(session3.token)).toBeUndefined();
  });

  it("validates and changes local usernames without invalidating sessions", async () => {
    const dir = await makeTempDir();
    const store = await createAccountStore(dir);
    const alice = await store.createUser({
      username: "alice",
      password: "secret-password-1",
    });
    await store.createUser({ username: "bob", password: "secret-password-1" });
    const sessionUser = { ...alice, groups: [] };
    const session = await store.createSession(sessionUser, "local");

    const renamed = await store.setLocalUsername(alice.id, "Alice-2");
    expect(renamed.localUsername).toBe("alice-2");
    expect(await store.resolveSession(session.token)).toBeDefined();
    await expect(store.setLocalUsername(alice.id, "BOB")).rejects.toThrow(
      /username_taken/u,
    );
    await expect(
      store.setLocalUsername(alice.id, "not valid!"),
    ).rejects.toThrow(/lowercase letters/iu);
  });

  it("binds elevated authentication to the session and expires it independently", async () => {
    const dir = await makeTempDir();
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const store = await createAccountStore(dir, { now: () => clock });
    const user = await store.createUser({
      username: "alice",
      password: "secret-password-1",
    });

    const sessionUser = { ...user, groups: [] };
    const plain = await store.createSession(sessionUser, "local", 20 * 60_000);
    expect(
      (await store.resolveSession(plain.token))?.elevatedUntil,
    ).toBeUndefined();

    const elevated = await store.elevateSession(plain.token, 10 * 60 * 1000);
    expect(elevated).toBeDefined();
    expect(elevated!.token).not.toBe(plain.token);
    const resolved = await store.resolveSession(elevated!.token);
    expect(resolved?.elevatedUntil).toBe(
      new Date(clock + 10 * 60 * 1000).toISOString(),
    );

    clock += 10 * 60 * 1000 + 1;
    expect(
      (await store.resolveSession(elevated!.token))?.elevatedUntil,
    ).toBeUndefined();
    expect(await store.resolveSession(elevated!.token)).toBeDefined();

    const fresh = await store.createSession(sessionUser, "local", 20 * 60_000, {
      elevated: true,
    });
    expect(
      (await store.resolveSession(fresh.token))?.elevatedUntil,
    ).toBeDefined();
    await store.revokeSession(fresh.token);
    expect(
      await store.elevateSession(fresh.token, 10 * 60 * 1000),
    ).toBeUndefined();
  });

  it("supports passwordless users and hash-only single-use tokens", async () => {
    const dir = await makeTempDir();
    let clock = Date.parse("2026-01-01T00:00:00Z");
    const store = await createAccountStore(dir, { now: () => clock });
    const alice = await store.createUser({
      username: "alice",
      email: "alice@example.test",
    });

    expect(alice.emailVerified).toBe(false);
    expect(store.hasLocalUsers()).toBe(true);
    expect(store.hasLocalPassword(alice.id)).toBe(false);
    expect(
      await store.verifyLocalCredentials("alice", "secret-password-1"),
    ).toBeUndefined();

    const first = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 100,
    });
    expect(first).toBeDefined();
    expect(Buffer.from(first!.token, "base64url")).toHaveLength(48);
    const firstHash = createHash("sha256").update(first!.token).digest("hex");
    const stored = JSON.parse(
      await readFile(join(dir, "user-tokens.json"), "utf8"),
    ) as Array<{ tokenHash: string }>;
    expect(stored).toEqual([expect.objectContaining({ tokenHash: firstHash })]);
    expect(JSON.stringify(stored)).not.toContain(first!.token);

    const replacement = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 100,
    });
    expect(
      await store.consumeUserToken(first!.token, "password-reset"),
    ).toBeUndefined();
    expect(
      (await store.consumeUserToken(replacement!.token, "password-reset"))?.id,
    ).toBe(alice.id);
    expect(
      await store.consumeUserToken(replacement!.token, "password-reset"),
    ).toBeUndefined();

    const expiring = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 100,
    });
    clock += 101;
    expect(
      await store.consumeUserToken(expiring!.token, "password-reset"),
    ).toBeUndefined();
  });

  it("preserves existing reset tokens when replacement is disabled", async () => {
    const store = await createAccountStore(await makeTempDir());
    const alice = await store.createUser({ username: "alice" });
    const adminToken = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 60_000,
    });
    const forgotToken = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 60_000,
      replaceExisting: false,
    });

    expect(
      (await store.consumeUserToken(adminToken!.token, "password-reset"))?.id,
    ).toBe(alice.id);
    expect(
      (await store.consumeUserToken(forgotToken!.token, "password-reset"))?.id,
    ).toBe(alice.id);
  });

  it("resets a password once and revokes all existing sessions", async () => {
    const store = await createAccountStore(await makeTempDir());
    const alice = await store.createUser({
      username: "alice",
      email: "alice@example.test",
      password: "original-password",
    });
    const verified = await store.verifyLocalCredentials(
      "alice",
      "original-password",
    );
    const sessionA = await store.createSession(verified!, "local");
    const sessionB = await store.createSession(verified!, "local");
    const reset = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 60_000,
    });

    const resetUser = await store.resetPassword(
      reset!.token,
      "replacement-password",
    );
    expect(resetUser?.id).toBe(alice.id);
    expect(resetUser?.emailVerified).toBe(false);
    expect(await store.resolveSession(sessionA.token)).toBeUndefined();
    expect(await store.resolveSession(sessionB.token)).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("alice", "original-password"),
    ).toBeUndefined();
    expect(
      await store.verifyLocalCredentials("alice", "replacement-password"),
    ).toBeDefined();
    expect(
      await store.resetPassword(reset!.token, "another-password"),
    ).toBeUndefined();
  });

  it("invalidates reset tokens when credentials change but keeps email tokens", async () => {
    const store = await createAccountStore(await makeTempDir());
    const alice = await store.createUser({
      username: "alice",
      email: "alice@example.test",
    });
    const reset = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 60_000,
    });
    const verification = await store.createUserToken({
      userId: alice.id,
      purpose: "email-verify",
      expiresInMs: 60_000,
    });

    await store.setLocalCredential(alice.id, "alice", "replacement-password");

    expect(
      await store.resetPassword(reset!.token, "another-password"),
    ).toBeUndefined();
    expect(
      (await store.verifyUserEmail(verification!.token))?.emailVerified,
    ).toBe(true);

    const nextReset = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 60_000,
    });
    await store.setPassword(alice.id, "second-replacement-password");
    expect(
      await store.resetPassword(nextReset!.token, "another-password"),
    ).toBeUndefined();
  });

  it("invalidates reset tokens when a reload brings in a new password", async () => {
    const dir = await makeTempDir();
    const store = await createAccountStore(dir);
    const alice = await store.createUser({ username: "alice" });
    const createReset = () =>
      store.createUserToken({
        userId: alice.id,
        purpose: "password-reset",
        expiresInMs: 60_000,
      });
    const reset = await createReset();
    const admin = createDirFileStore(dir);
    const path = `users/${alice.id}.json`;
    const record = JSON.parse((await admin.read(path))!) as object;
    await admin.commit(
      [{ path, content: JSON.stringify({ ...record, passwordHash: "new" }) }],
      "Sync",
    );
    await store.reload();
    expect(
      await store.resetPassword(reset!.token, "another-password"),
    ).toBeUndefined();
    const later = await createReset();
    await store.reload();
    expect(
      await store.resetPassword(later!.token, "another-password"),
    ).toBeDefined();
  });

  it("verifies the e-mail address only for an e-mailed reset token", async () => {
    const store = await createAccountStore(await makeTempDir());
    const alice = await store.createUser({
      username: "alice",
      email: "alice@example.test",
    });
    const reset = await store.createUserToken({
      userId: alice.id,
      purpose: "password-reset",
      expiresInMs: 60_000,
      bindEmail: true,
    });
    expect(reset?.email).toBe("alice@example.test");

    const updated = await store.resetPassword(
      reset!.token,
      "replacement-password",
    );

    expect(updated?.emailVerified).toBe(true);
    expect(
      await store.verifyLocalCredentials("alice", "replacement-password"),
    ).toBeDefined();
  });

  it("clears email verification on change and binds verification tokens to email", async () => {
    const store = await createAccountStore(await makeTempDir());
    const alice = await store.findOrProvisionOidcUser({
      provider: "oidc",
      subject: "verified-email-user",
      email: "alice@example.test",
      emailVerified: true,
    });
    expect(alice.emailVerified).toBe(true);

    const changed = await store.updateUser(alice.id, {
      email: "new-alice@example.test",
    });
    expect(changed?.emailVerified).toBe(false);

    const stale = await store.createUserToken({
      userId: alice.id,
      purpose: "email-verify",
      expiresInMs: 60_000,
    });
    await store.updateUser(alice.id, { email: "other@example.test" });
    expect(await store.verifyUserEmail(stale!.token)).toBeUndefined();

    const current = await store.createUserToken({
      userId: alice.id,
      purpose: "email-verify",
      expiresInMs: 60_000,
    });
    expect((await store.verifyUserEmail(current!.token))?.emailVerified).toBe(
      true,
    );
    expect(await store.verifyUserEmail(current!.token)).toBeUndefined();
  });

  it("keeps sessions on initial local credential setup and revokes them on password rotation", async () => {
    const store = await createAccountStore(await makeTempDir());
    const oidcUser = await store.findOrProvisionOidcUser({
      provider: "authelia",
      subject: "oidc-session-user",
      username: "oidc-session-user",
      name: "OIDC User",
    });
    const oidcSessionUser = {
      id: oidcUser.id,
      name: oidcUser.name,
      identities: oidcUser.identities,
      groups: [],
      provider: "authelia",
    };
    const oidcSession = await store.createSession(
      oidcSessionUser,
      "authelia",
      60_000,
    );

    await store.setLocalCredential(
      oidcUser.id,
      "oidc-session-user",
      "first-local-password",
    );
    expect(await store.resolveSession(oidcSession.token)).toBeDefined();

    const verified = await store.verifyLocalCredentials(
      "oidc-session-user",
      "first-local-password",
    );
    expect(verified).toBeDefined();
    const sessionA = await store.createSession(verified!, "local", 60_000);
    const sessionB = await store.createSession(verified!, "local", 60_000);
    const resolvedA = await store.resolveSession(sessionA.token);
    expect(resolvedA?.sessionHash).toBeDefined();

    await store.setLocalCredential(
      oidcUser.id,
      "oidc-session-user",
      "second-local-password",
    );

    expect(await store.resolveSession(sessionA.token)).toBeUndefined();
    expect(store.isSessionActive(resolvedA!.sessionHash!)).toBe(false);
    expect(await store.resolveSession(sessionB.token)).toBeUndefined();

    // A newly minted session at the bumped sessionVersion is active and survives profile edits.
    const fresh = await store.createSession(verified!, "local", 60_000);
    const resolvedFresh = await store.resolveSession(fresh.token);
    expect(resolvedFresh).toBeDefined();
    expect(store.isSessionActive(resolvedFresh!.sessionHash!)).toBe(true);
    await store.updateUser(oidcUser.id, { name: "Renamed User" });
    expect(await store.resolveSession(fresh.token)).toMatchObject({
      id: oidcUser.id,
      name: "Renamed User",
    });
    expect(store.isSessionActive(resolvedFresh!.sessionHash!)).toBe(true);
  });

  it("auto-provisions OIDC users and supports multi-provider linking without auto-merge", async () => {
    const dir = await makeTempDir();
    const store = await createAccountStore(dir);

    const oidcUser = await store.findOrProvisionOidcUser({
      provider: "authelia",
      subject: "sub-1",
      username: "alice",
      name: "Alice",
      email: "alice@example.com",
    });
    expect(oidcUser.identities).toHaveLength(1);
    expect(oidcUser.localUsername).toBeUndefined();

    // Same email on a second provider creates a distinct user (never auto-merged).
    const otherUser = await store.findOrProvisionOidcUser({
      provider: "keycloak",
      subject: "kc-99",
      username: "alice",
      name: "Alice KC",
      email: "alice@example.com",
    });
    expect(otherUser.id).not.toBe(oidcUser.id);

    // Linking an already-claimed identity fails with identity_already_linked.
    await expect(
      store.linkOidcIdentity(oidcUser.id, {
        provider: "keycloak",
        subject: "kc-99",
      }),
    ).rejects.toThrow("identity_already_linked");

    // Linking an unclaimed second provider succeeds.
    const linked = await store.linkOidcIdentity(oidcUser.id, {
      provider: "github",
      subject: "gh-42",
      username: "alice-gh",
    });
    expect(linked.identities).toHaveLength(2);
    expect(store.findUserByOidcIdentity("github", "gh-42")?.id).toBe(
      oidcUser.id,
    );

    // Unlinking one provider works, but unlinking the last login method fails.
    const afterUnlink = await store.unlinkOidcIdentity(
      oidcUser.id,
      "github",
      "gh-42",
    );
    expect(afterUnlink.identities).toHaveLength(1);
    await expect(
      store.unlinkOidcIdentity(oidcUser.id, "authelia", "sub-1"),
    ).rejects.toThrow("last_login_method");
  });

  it("signs and verifies session cookies, rejecting forged values, and parses PAT headers", () => {
    const signer = createCookieSigner("test-cookie-secret");
    const cookie = sessionCookieHeader("tok-123", signer, { secure: true });
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(sessionTokenFromCookie(cookie.split(";")[0], signer)).toBe(
      "tok-123",
    );
    // Forged / tampered / wrong-secret cookies are rejected immediately.
    expect(
      sessionTokenFromCookie("musicociel_session=tok-123", signer),
    ).toBeUndefined();
    expect(
      sessionTokenFromCookie(cookie.split(";")[0]!.slice(0, -2) + "xx", signer),
    ).toBeUndefined();
    const otherSigner = createCookieSigner("different-secret");
    expect(
      sessionTokenFromCookie(cookie.split(";")[0], otherSigner),
    ).toBeUndefined();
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
    let patEditorAllowed = true;
    const auth = await createAuth({
      dataDir: dir,
      policy: {
        roles: {
          server: { flat: ["admin"] },
          "library:": { ordered: ["viewer", "editor", "owner"] },
        },
        admin: { scope: "server", role: "admin" },
        passAllowed: () => false,
        deviceAllowed: () => false,
        patAllowed: (scope, role) =>
          scope.startsWith("library:") &&
          (role === "viewer" || (patEditorAllowed && role === "editor")),
      },
    });
    const alice = await accounts.createUser({
      username: "alice",
      password: "password-1234",
    });
    await auth.seedAdmins([userSubject(alice.id)]);

    const { token: scopedToken } = await accounts.createPat({
      user: {
        id: alice.id,
        name: alice.name,
        localUsername: alice.localUsername,
        identities: alice.identities,
        groups: [],
      },
      label: "CI sync for hymns",
      scopes: [{ scope: "library:hymns", rights: ["editor"] }],
    });
    expect(scopedToken).toHaveLength("mcpat_".length + 64);
    expect(
      Buffer.from(scopedToken.slice("mcpat_".length), "base64url"),
    ).toHaveLength(48);
    const resolved = await accounts.resolvePat(scopedToken);
    expect(resolved).toBeDefined();

    const patPrincipal = {
      user: resolved!.user,
      patId: resolved!.pat.id,
      ...(resolved!.pat.scopes ? { patScopes: resolved!.pat.scopes } : {}),
    };
    expect(auth.can(patPrincipal, "library:hymns", "editor")).toBe(true);
    expect(auth.can(patPrincipal, "library:hymns", "viewer")).toBe(true);
    expect(auth.can(patPrincipal, "library:hymns", "owner")).toBe(false);
    expect(auth.can(patPrincipal, "library:other", "viewer")).toBe(false);
    expect(auth.can(patPrincipal, "server", "admin")).toBe(false);

    const { token: unscopedToken } = await accounts.createPat({
      user: {
        id: alice.id,
        name: alice.name,
        localUsername: alice.localUsername,
        identities: alice.identities,
        groups: [],
      },
      label: "Unscoped automation",
    });
    const unscoped = await accounts.resolvePat(unscopedToken);
    const unscopedPrincipal = {
      user: unscoped!.user,
      patId: unscoped!.pat.id,
    };
    expect(auth.can(unscopedPrincipal, "library:hymns", "editor")).toBe(true);
    expect(auth.can(unscopedPrincipal, "server", "admin")).toBe(false);

    patEditorAllowed = false;
    expect(auth.can(patPrincipal, "library:hymns", "editor")).toBe(false);
    expect(auth.can(patPrincipal, "library:hymns", "viewer")).toBe(true);
    expect(auth.can(unscopedPrincipal, "library:hymns", "editor")).toBe(false);
    // PATs cannot grant rights or mutate auth state even if unscoped.
    await expect(
      auth.createGroup(
        { user: resolved!.user, patId: resolved!.pat.id },
        "Sneaky",
      ),
    ).rejects.toThrow(/forbidden/i);

    // Revoking PAT invalidates it immediately.
    expect(await accounts.revokePat(resolved!.pat.id, "bob")).toBe(false);
    expect(await accounts.revokePat(resolved!.pat.id, alice.id)).toBe(true);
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
            preferred_email: "alice+custom@example.test",
            email_verified: true,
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

    const oidcSigner = createCookieSigner("oidc-test-secret");
    const oidc = createOidcManager(
      [
        {
          id: "authelia",
          name: "Authelia",
          issuer,
          clientId: "musicociel-client",
          clientSecret: "super-secret",
          claims: { email: "preferred_email" },
        },
      ],
      { signer: oidcSigner, fetchImpl: mockFetch },
    );

    expect(oidc.listProviders()).toEqual([
      { id: "authelia", name: "Authelia" },
    ]);
    expect(safeSameOriginUrl("/.//evil.example")).toBeUndefined();
    expect(safeSameOriginUrl("//evil")).toBeUndefined();
    expect(safeSameOriginUrl("/\\evil")).toBeUndefined();
    expect(safeSameOriginUrl("https://evil")).toBeUndefined();
    expect(safeSameOriginUrl("/lib/x?y#z")).toBe("/lib/x?y#z");
    expect(safeSameOriginUrl("/#/join#i=x")).toBe("/#/join#i=x");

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
    expect(result.identity).toEqual({
      provider: "authelia",
      subject: "sub-alice",
      username: "alice",
      name: "Alice Authelia",
      email: "alice+custom@example.test",
      groups: [
        oidcGroupId("authelia", "admins"),
        oidcGroupId("authelia", "choir"),
      ],
    });
    expect(result.identity.emailVerified).toBeUndefined();

    const startedReauth = await oidc.startLogin({
      providerId: "authelia",
      redirectUri: "https://music.example.test/auth/callback",
      returnTo: "/auth/account",
      reauthUserId: "user-1",
    });
    const reauthUrl = new URL(startedReauth.authorizationUrl);
    expect(reauthUrl.searchParams.get("prompt")).toBe("login");
    expect(reauthUrl.searchParams.get("max_age")).toBe("0");
    capturedNonce = reauthUrl.searchParams.get("nonce") ?? "";
    const reauthResult = await oidc.handleCallback({
      code: "code-reauth",
      state: reauthUrl.searchParams.get("state") ?? "",
      cookieHeader: startedReauth.stateCookie.split(";")[0],
    });
    expect(reauthResult.reauthUserId).toBe("user-1");

    const startedLink = await oidc.startLogin({
      providerId: "authelia",
      redirectUri: "https://music.example.test/auth/callback",
      linkUserId: "user-1",
    });
    const linkUrl = new URL(startedLink.authorizationUrl);
    expect(linkUrl.searchParams.get("prompt")).toBe("login");
    expect(linkUrl.searchParams.get("max_age")).toBe("0");
  });
});
