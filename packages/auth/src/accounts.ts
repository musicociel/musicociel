import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CookieSigner } from "./cookies.js";
import type {
  AccountUserInfo,
  LinkedOidcIdentity,
  PatInfo,
  PatScope,
  UserInfo,
} from "./index.js";

export const SESSION_COOKIE_NAME = "musicociel_session";
export const PAT_PREFIX = "mcpat_";
const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

interface UserRecord extends AccountUserInfo {
  passwordHash?: string;
}

interface SessionRecord {
  id: string;
  hash: string;
  userId: string;
  provider: string;
  /** Provider-scoped OIDC groups (and mapped app groups) captured at login. */
  groups: string[];
  created: string;
  expiresAt: string;
  lastSeen: string;
}

interface PatRecord extends PatInfo {
  hash: string;
  /** Provider-scoped OIDC groups captured if the PAT was minted from an OIDC session. */
  sessionGroups?: string[];
}

export type UserTokenPurpose = "password-reset" | "email-verify";

interface UserTokenRecord {
  id: string;
  userId: string;
  purpose: UserTokenPurpose;
  tokenHash: string;
  email?: string;
  expiresAt: string;
  used: boolean;
}

export interface CreatedUserToken {
  token: string;
  expiresAt: string;
  email?: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derived) => {
        if (err) reject(err);
        else resolve(derived);
      },
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Password must be at least ${String(MIN_PASSWORD_LENGTH)} characters`,
    );
  }
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPasswordHash(
  password: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, saltHex, keyHex] = parts;
  if (!saltHex || !keyHex) return false;
  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(saltHex, "hex");
    expected = Buffer.from(keyHex, "hex");
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length !== SCRYPT_KEYLEN) return false;
  const actual = await scryptAsync(password, salt);
  return timingSafeEqual(actual, expected);
}

const VALID_USERNAME = /^[a-z0-9][a-z0-9._-]{0,62}$/u;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return VALID_USERNAME.test(username);
}

function cloneIdentities(
  identities: readonly LinkedOidcIdentity[] | undefined,
): LinkedOidcIdentity[] {
  return (identities ?? []).map((i) => ({ ...i }));
}

function publicUser(record: UserRecord): AccountUserInfo {
  return {
    id: record.id,
    name: record.name,
    ...(record.email ? { email: record.email } : {}),
    emailVerified: Boolean(record.emailVerified),
    ...(record.localUsername ? { localUsername: record.localUsername } : {}),
    identities: cloneIdentities(record.identities),
    ...(record.disabled ? { disabled: true } : {}),
    created: record.created,
    updated: record.updated,
  };
}

function toUserInfo(
  record: UserRecord,
  provider?: string,
  groups: readonly string[] = [],
): UserInfo {
  return {
    id: record.id,
    name: record.name,
    ...(record.email ? { email: record.email } : {}),
    emailVerified: Boolean(record.emailVerified),
    ...(record.localUsername ? { localUsername: record.localUsername } : {}),
    identities: cloneIdentities(record.identities),
    groups: [...groups],
    ...(provider ? { provider } : {}),
  };
}

function publicPat(record: PatRecord): PatInfo {
  return {
    id: record.id,
    prefix: record.prefix,
    userId: record.userId,
    label: record.label,
    ...(record.scopes && record.scopes.length > 0
      ? {
          scopes: record.scopes.map((s) => ({
            scope: s.scope,
            rights: [...s.rights],
          })),
        }
      : {}),
    created: record.created,
    ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
    ...(record.lastUsed ? { lastUsed: record.lastUsed } : {}),
    ...(record.revoked ? { revoked: true } : {}),
  };
}

async function readJsonArray<T>(filePath: string): Promise<T[]> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function atomicWriteJson(
  filePath: string,
  value: unknown,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temp, filePath);
}

export function sessionCookieHeader(
  token: string,
  signer: CookieSigner,
  options: { secure?: boolean; maxAgeSeconds?: number } = {},
): string {
  const maxAge =
    options.maxAgeSeconds ?? Math.floor(DEFAULT_SESSION_TTL_MS / 1000);
  const signed = signer.sign(SESSION_COOKIE_NAME, token);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signed)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${String(Math.max(0, maxAge))}`,
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookieHeader(
  options: { secure?: boolean } = {},
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function hashSessionToken(token: string): string {
  return sha256Hex(token);
}

export function sessionTokenFromCookie(
  cookieHeader: string | undefined,
  signer: CookieSigner,
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const value = part.slice(eq + 1).trim();
    if (!value) return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      return undefined;
    }
    return signer.verify(SESSION_COOKIE_NAME, decoded);
  }
  return undefined;
}

export function patFromAuthHeader(
  authHeader: string | undefined,
): string | undefined {
  if (!authHeader) return undefined;
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    return token.startsWith(PAT_PREFIX) ? token : undefined;
  }
  if (authHeader.startsWith("Basic ")) {
    const encoded = authHeader.slice("Basic ".length).trim();
    let decoded: string;
    try {
      decoded = Buffer.from(encoded, "base64").toString("utf8");
    } catch {
      return undefined;
    }
    const colon = decoded.indexOf(":");
    if (colon === -1) return undefined;
    const password = decoded.slice(colon + 1);
    return password.startsWith(PAT_PREFIX) ? password : undefined;
  }
  return undefined;
}

export interface OidcIdentityInput {
  provider: string;
  subject: string;
  username?: string;
  name?: string;
  email?: string;
  emailVerified?: boolean;
}

export interface AccountStore {
  hasLocalUsers(): boolean;
  hasLocalPassword(userId: string): boolean;
  listUsers(): AccountUserInfo[];
  getUser(id: string): AccountUserInfo | undefined;
  findUserByLocalUsername(username: string): AccountUserInfo | undefined;
  findUserByOidcIdentity(
    provider: string,
    subject: string,
  ): AccountUserInfo | undefined;
  createUser(input: {
    username: string;
    name?: string;
    email?: string;
    password?: string;
  }): Promise<AccountUserInfo>;
  createUserToken(input: {
    userId: string;
    purpose: UserTokenPurpose;
    expiresInMs: number;
    bindEmail?: boolean;
    replaceExisting?: boolean;
  }): Promise<CreatedUserToken | undefined>;
  consumeUserToken(
    token: string,
    purpose: UserTokenPurpose,
  ): Promise<AccountUserInfo | undefined>;
  resetPassword(
    token: string,
    password: string,
  ): Promise<AccountUserInfo | undefined>;
  verifyUserEmail(token: string): Promise<AccountUserInfo | undefined>;
  findOrProvisionOidcUser(input: OidcIdentityInput): Promise<AccountUserInfo>;
  linkOidcIdentity(
    userId: string,
    identity: OidcIdentityInput,
  ): Promise<AccountUserInfo>;
  unlinkOidcIdentity(
    userId: string,
    provider: string,
    subject: string,
  ): Promise<AccountUserInfo>;
  setLocalCredential(
    userId: string,
    username: string,
    password: string,
    opts?: { keepSessionHash?: string },
  ): Promise<AccountUserInfo>;
  verifyLocalCredentials(
    username: string,
    password: string,
  ): Promise<UserInfo | undefined>;
  setPassword(id: string, password: string): Promise<boolean>;
  updateUser(
    id: string,
    patch: {
      name?: string;
      email?: string | null;
      disabled?: boolean;
    },
  ): Promise<AccountUserInfo | undefined>;
  deleteUser(id: string): Promise<boolean>;

  createSession(
    user: UserInfo,
    provider: string,
    ttlMs?: number,
  ): Promise<{ token: string; expiresAt: string }>;
  resolveSession(token: string): Promise<UserInfo | undefined>;
  isSessionActive(tokenHash: string): boolean;
  revokeSession(token: string): Promise<void>;
  revokeUserSessions(userId: string): Promise<void>;

  createPat(input: {
    user: UserInfo;
    label: string;
    scopes?: PatScope[];
    expiresAt?: string;
  }): Promise<{ pat: PatInfo; token: string }>;
  listPats(userId?: string): PatInfo[];
  resolvePat(
    token: string,
  ): Promise<{ pat: PatInfo; user: UserInfo } | undefined>;
  isPatActive(id: string): boolean;
  revokePat(id: string, actorUserId?: string): Promise<boolean>;
  revokeUserPats(userId: string): Promise<void>;
}

export async function createAccountStore(
  dataDir: string,
  options: { now?: () => number } = {},
): Promise<AccountStore> {
  const now = options.now ?? (() => Date.now());
  const paths = {
    users: join(dataDir, "users.json"),
    sessions: join(dataDir, "sessions.json"),
    pats: join(dataDir, "pats.json"),
    userTokens: join(dataDir, "user-tokens.json"),
  };

  let users = (await readJsonArray<UserRecord>(paths.users)).map((u) => ({
    ...u,
    identities: cloneIdentities(u.identities),
  }));
  let sessions = await readJsonArray<SessionRecord>(paths.sessions);
  let pats = await readJsonArray<PatRecord>(paths.pats);
  let userTokens = await readJsonArray<UserTokenRecord>(paths.userTokens);

  let writeQueue: Promise<void> = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const result = writeQueue.then(fn, fn);
    writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function pruneExpiredSessions(): boolean {
    const current = now();
    const before = sessions.length;
    sessions = sessions.filter((s) => Date.parse(s.expiresAt) > current);
    return sessions.length !== before;
  }

  function saveUserTokens(): Promise<void> {
    const current = now();
    userTokens = userTokens.filter(
      (token) => !token.used && Date.parse(token.expiresAt) > current,
    );
    return atomicWriteJson(paths.userTokens, userTokens);
  }

  async function clearPasswordResetTokens(userId: string): Promise<void> {
    const previousLength = userTokens.length;
    userTokens = userTokens.filter(
      (token) => token.userId !== userId || token.purpose !== "password-reset",
    );
    if (userTokens.length !== previousLength) await saveUserTokens();
  }

  function findValidUserToken(
    rawToken: string,
    purpose: UserTokenPurpose,
  ): { token: UserTokenRecord; owner: UserRecord } | undefined {
    const hash = sha256Hex(rawToken);
    const candidate = userTokens.find((entry) => entry.tokenHash === hash);
    const expectedHash =
      candidate && /^[0-9a-f]{64}$/iu.test(candidate.tokenHash)
        ? Buffer.from(candidate.tokenHash, "hex")
        : Buffer.alloc(32);
    const hashMatches = timingSafeEqual(expectedHash, Buffer.from(hash, "hex"));
    if (!candidate || !hashMatches || candidate.purpose !== purpose) {
      return undefined;
    }
    const owner = findById(candidate.userId);
    if (
      !owner ||
      owner.disabled ||
      candidate.used ||
      Date.parse(candidate.expiresAt) <= now() ||
      (purpose === "password-reset" && !owner.localUsername) ||
      (candidate.email !== undefined && owner.email !== candidate.email) ||
      (purpose === "email-verify" && !candidate.email)
    ) {
      return undefined;
    }
    return { token: candidate, owner };
  }

  function findById(id: string): UserRecord | undefined {
    return users.find((u) => u.id === id);
  }

  function findByLocalUsername(username: string): UserRecord | undefined {
    const normalized = normalizeUsername(username);
    return users.find((u) => u.localUsername === normalized);
  }

  function findByOidc(
    provider: string,
    subject: string,
  ): UserRecord | undefined {
    return users.find((u) =>
      u.identities.some(
        (i) => i.provider === provider && i.subject === subject,
      ),
    );
  }

  return {
    hasLocalUsers() {
      return users.some((u) => !u.disabled && Boolean(u.localUsername));
    },

    hasLocalPassword(userId) {
      const user = findById(userId);
      return Boolean(user?.localUsername && user.passwordHash);
    },

    listUsers() {
      return users.map(publicUser);
    },

    getUser(id) {
      const found = findById(id);
      return found ? publicUser(found) : undefined;
    },

    findUserByLocalUsername(username) {
      const found = findByLocalUsername(username);
      return found ? publicUser(found) : undefined;
    },

    findUserByOidcIdentity(provider, subject) {
      const found = findByOidc(provider, subject);
      return found ? publicUser(found) : undefined;
    },

    async createUser(input) {
      const username = normalizeUsername(input.username);
      if (!isValidUsername(username)) {
        throw new Error(
          "Username must be 1–63 lowercase letters, digits, '.', '_' or '-'",
        );
      }
      const passwordHash =
        input.password === undefined
          ? undefined
          : await hashPassword(input.password);
      return serialize(async () => {
        if (users.some((u) => u.localUsername === username)) {
          throw new Error(`User "${username}" already exists`);
        }
        const timestamp = new Date(now()).toISOString();
        const record: UserRecord = {
          id: randomUUID(),
          name: input.name?.trim() || username,
          ...(input.email?.trim()
            ? { email: input.email.trim(), emailVerified: false }
            : {}),
          localUsername: username,
          ...(passwordHash ? { passwordHash } : {}),
          identities: [],
          created: timestamp,
          updated: timestamp,
        };
        users = [...users, record];
        await atomicWriteJson(paths.users, users);
        return publicUser(record);
      });
    },

    async createUserToken(input) {
      if (!Number.isFinite(input.expiresInMs) || input.expiresInMs <= 0) {
        throw new Error("Token expiry must be a positive duration");
      }
      const token = randomBytes(32).toString("base64url");
      return serialize(async () => {
        const owner = findById(input.userId);
        if (
          !owner ||
          owner.disabled ||
          (input.purpose === "password-reset" && !owner.localUsername) ||
          (input.purpose === "email-verify" && !owner.email)
        ) {
          return undefined;
        }
        const expiresAt = new Date(now() + input.expiresInMs).toISOString();
        const email =
          owner.email && (input.bindEmail || input.purpose === "email-verify")
            ? owner.email
            : undefined;
        if (input.replaceExisting !== false) {
          userTokens = userTokens.filter(
            (entry) =>
              entry.userId !== owner.id || entry.purpose !== input.purpose,
          );
        }
        userTokens.push({
          id: randomUUID(),
          userId: owner.id,
          purpose: input.purpose,
          tokenHash: sha256Hex(token),
          ...(email ? { email } : {}),
          expiresAt,
          used: false,
        });
        await saveUserTokens();
        return { token, expiresAt, ...(email ? { email } : {}) };
      });
    },

    async consumeUserToken(rawToken, purpose) {
      return serialize(async () => {
        const found = findValidUserToken(rawToken, purpose);
        if (!found) return undefined;
        found.token.used = true;
        await saveUserTokens();
        return publicUser(found.owner);
      });
    },

    async resetPassword(rawToken, password) {
      const passwordHash = await hashPassword(password);
      return serialize(async () => {
        const found = findValidUserToken(rawToken, "password-reset");
        if (!found) return undefined;
        const updated: UserRecord = {
          ...found.owner,
          passwordHash,
          emailVerified: Boolean(
            found.owner.emailVerified ||
            (found.token.email && found.owner.email === found.token.email),
          ),
          updated: new Date(now()).toISOString(),
        };
        users = users.map((user) =>
          user.id === found.owner.id ? updated : user,
        );
        sessions = sessions.filter(
          (session) => session.userId !== found.owner.id,
        );
        await atomicWriteJson(paths.users, users);
        await atomicWriteJson(paths.sessions, sessions);
        await clearPasswordResetTokens(found.owner.id);
        return publicUser(updated);
      });
    },

    async verifyUserEmail(rawToken) {
      return serialize(async () => {
        const found = findValidUserToken(rawToken, "email-verify");
        if (!found) return undefined;
        const updated: UserRecord = {
          ...found.owner,
          emailVerified: true,
          updated: new Date(now()).toISOString(),
        };
        users = users.map((user) =>
          user.id === found.owner.id ? updated : user,
        );
        found.token.used = true;
        await atomicWriteJson(paths.users, users);
        await saveUserTokens();
        return publicUser(updated);
      });
    },

    async findOrProvisionOidcUser(input) {
      const provider = input.provider.trim();
      const subject = input.subject.trim();
      if (!provider || !subject) {
        throw new Error("OIDC provider and subject are required");
      }
      return serialize(async () => {
        const existing = findByOidc(provider, subject);
        const timestamp = new Date(now()).toISOString();
        if (existing) {
          if (existing.disabled) {
            throw Object.assign(new Error("account_disabled"), { status: 403 });
          }
          let changed = false;
          const nextIdentities = existing.identities.map((ident) => {
            if (ident.provider !== provider || ident.subject !== subject)
              return ident;
            const nextUsername = input.username?.trim() || ident.username;
            const nextEmail = input.email?.trim() || ident.email;
            if (nextUsername !== ident.username || nextEmail !== ident.email) {
              changed = true;
              return {
                ...ident,
                ...(nextUsername ? { username: nextUsername } : {}),
                ...(nextEmail ? { email: nextEmail } : {}),
              };
            }
            return ident;
          });
          const nextName = existing.name || input.name?.trim() || subject;
          const nextEmail = existing.email || input.email?.trim() || undefined;
          const nextEmailVerified = Boolean(
            nextEmail &&
            (existing.emailVerified ||
              (input.emailVerified && nextEmail === input.email?.trim())),
          );
          if (
            changed ||
            nextName !== existing.name ||
            nextEmail !== existing.email ||
            nextEmailVerified !== Boolean(existing.emailVerified)
          ) {
            const updated: UserRecord = {
              ...existing,
              name: nextName,
              ...(nextEmail ? { email: nextEmail } : {}),
              emailVerified: nextEmailVerified,
              identities: nextIdentities,
              updated: timestamp,
            };
            users = users.map((u) => (u.id === existing.id ? updated : u));
            await atomicWriteJson(paths.users, users);
            return publicUser(updated);
          }
          return publicUser(existing);
        }

        const record: UserRecord = {
          id: randomUUID(),
          name:
            input.name?.trim() ||
            input.username?.trim() ||
            `${provider}/${subject}`,
          ...(input.email?.trim()
            ? {
                email: input.email.trim(),
                emailVerified: input.emailVerified === true,
              }
            : {}),
          identities: [
            {
              provider,
              subject,
              ...(input.username?.trim()
                ? { username: input.username.trim() }
                : {}),
              ...(input.email?.trim() ? { email: input.email.trim() } : {}),
              linkedAt: timestamp,
            },
          ],
          created: timestamp,
          updated: timestamp,
        };
        users = [...users, record];
        await atomicWriteJson(paths.users, users);
        return publicUser(record);
      });
    },

    async linkOidcIdentity(userId, identity) {
      const provider = identity.provider.trim();
      const subject = identity.subject.trim();
      if (!provider || !subject) {
        throw Object.assign(new Error("invalid_identity"), { status: 400 });
      }
      return serialize(async () => {
        const target = findById(userId);
        if (!target || target.disabled) {
          throw Object.assign(new Error("not_found"), { status: 404 });
        }
        const owner = findByOidc(provider, subject);
        if (owner && owner.id !== userId) {
          throw Object.assign(new Error("identity_already_linked"), {
            status: 409,
          });
        }
        const timestamp = new Date(now()).toISOString();
        const alreadyLinked = target.identities.some(
          (i) => i.provider === provider && i.subject === subject,
        );
        const nextIdentities: LinkedOidcIdentity[] = alreadyLinked
          ? target.identities.map((i) =>
              i.provider === provider && i.subject === subject
                ? {
                    ...i,
                    ...(identity.username?.trim()
                      ? { username: identity.username.trim() }
                      : {}),
                    ...(identity.email?.trim()
                      ? { email: identity.email.trim() }
                      : {}),
                  }
                : i,
            )
          : [
              ...target.identities,
              {
                provider,
                subject,
                ...(identity.username?.trim()
                  ? { username: identity.username.trim() }
                  : {}),
                ...(identity.email?.trim()
                  ? { email: identity.email.trim() }
                  : {}),
                linkedAt: timestamp,
              },
            ];
        const updated: UserRecord = {
          ...target,
          identities: nextIdentities,
          updated: timestamp,
        };
        users = users.map((u) => (u.id === userId ? updated : u));
        await atomicWriteJson(paths.users, users);
        return publicUser(updated);
      });
    },

    async unlinkOidcIdentity(userId, provider, subject) {
      return serialize(async () => {
        const target = findById(userId);
        if (!target) {
          throw Object.assign(new Error("not_found"), { status: 404 });
        }
        const remaining = target.identities.filter(
          (i) => !(i.provider === provider && i.subject === subject),
        );
        if (remaining.length === target.identities.length) {
          throw Object.assign(new Error("not_found"), { status: 404 });
        }
        const hasLocal = Boolean(target.localUsername && target.passwordHash);
        if (!hasLocal && remaining.length === 0) {
          throw Object.assign(new Error("last_login_method"), { status: 409 });
        }
        const updated: UserRecord = {
          ...target,
          identities: remaining,
          updated: new Date(now()).toISOString(),
        };
        users = users.map((u) => (u.id === userId ? updated : u));
        const prevSessions = sessions.length;
        const prevPats = pats.length;
        sessions = sessions.filter(
          (s) =>
            !(
              s.userId === userId &&
              (s.provider === provider ||
                s.groups.some((g) => g.startsWith(`oidc:${provider}:`)))
            ),
        );
        pats = pats.filter(
          (p) => !(p.userId === userId && p.sessionGroups !== undefined),
        );
        await atomicWriteJson(paths.users, users);
        if (sessions.length !== prevSessions)
          await atomicWriteJson(paths.sessions, sessions);
        if (pats.length !== prevPats) await atomicWriteJson(paths.pats, pats);
        return publicUser(updated);
      });
    },

    async setLocalCredential(userId, rawUsername, password, opts) {
      const username = normalizeUsername(rawUsername);
      if (!isValidUsername(username)) {
        throw Object.assign(
          new Error(
            "Username must be 1–63 lowercase letters, digits, '.', '_' or '-'",
          ),
          { status: 400 },
        );
      }
      const passwordHash = await hashPassword(password);
      return serialize(async () => {
        const target = findById(userId);
        if (!target || target.disabled) {
          throw Object.assign(new Error("not_found"), { status: 404 });
        }
        const conflict = users.find(
          (u) => u.localUsername === username && u.id !== userId,
        );
        if (conflict) {
          throw Object.assign(new Error("username_taken"), { status: 409 });
        }
        const updated: UserRecord = {
          ...target,
          localUsername: username,
          passwordHash,
          updated: new Date(now()).toISOString(),
        };
        users = users.map((u) => (u.id === userId ? updated : u));
        await atomicWriteJson(paths.users, users);
        await clearPasswordResetTokens(userId);
        if (target.passwordHash) {
          const previousSessions = sessions.length;
          sessions = sessions.filter(
            (session) =>
              session.userId !== userId ||
              session.hash === opts?.keepSessionHash,
          );
          if (sessions.length !== previousSessions)
            await atomicWriteJson(paths.sessions, sessions);
        }
        return publicUser(updated);
      });
    },

    async verifyLocalCredentials(username, password) {
      const normalized = normalizeUsername(username);
      const found = findByLocalUsername(normalized);
      if (!found || found.disabled || !found.passwordHash) {
        // Run dummy scrypt to reduce timing discrepancy on unknown usernames.
        await scryptAsync(password, Buffer.alloc(16, 1));
        return undefined;
      }
      const ok = await verifyPasswordHash(password, found.passwordHash);
      if (!ok) return undefined;
      const latest = findById(found.id);
      if (
        !latest ||
        latest.disabled ||
        latest.passwordHash !== found.passwordHash
      )
        return undefined;
      return toUserInfo(latest, "local", []);
    },

    async setPassword(id, password) {
      const passwordHash = await hashPassword(password);
      return serialize(async () => {
        const current = findById(id) ?? findByLocalUsername(id);
        if (!current || !current.localUsername) return false;
        const updated: UserRecord = {
          ...current,
          passwordHash,
          updated: new Date(now()).toISOString(),
        };
        users = users.map((u) => (u.id === current.id ? updated : u));
        await atomicWriteJson(paths.users, users);
        await clearPasswordResetTokens(current.id);
        // Revoke existing sessions on password change.
        sessions = sessions.filter((s) => s.userId !== current.id);
        await atomicWriteJson(paths.sessions, sessions);
        return true;
      });
    },

    async updateUser(id, patch) {
      return serialize(async () => {
        const current = findById(id);
        if (!current) return undefined;
        const next: UserRecord = {
          id: current.id,
          name:
            patch.name !== undefined
              ? patch.name.trim() || current.localUsername || current.id
              : current.name,
          ...(current.localUsername
            ? { localUsername: current.localUsername }
            : {}),
          ...(current.passwordHash
            ? { passwordHash: current.passwordHash }
            : {}),
          identities: cloneIdentities(current.identities),
          created: current.created,
          updated: new Date(now()).toISOString(),
        };
        const nextEmail =
          patch.email === null
            ? undefined
            : patch.email !== undefined
              ? patch.email.trim() || undefined
              : current.email;
        if (nextEmail) next.email = nextEmail;
        const emailChanged = nextEmail !== current.email;
        next.emailVerified = Boolean(
          nextEmail && !emailChanged && current.emailVerified,
        );
        const nextDisabled =
          patch.disabled !== undefined ? patch.disabled : current.disabled;
        if (nextDisabled) next.disabled = true;
        users = users.map((u) => (u.id === id ? next : u));
        await atomicWriteJson(paths.users, users);
        if (emailChanged) {
          userTokens = userTokens.filter((token) => token.userId !== id);
          await saveUserTokens();
        }
        if (next.disabled) {
          sessions = sessions.filter((s) => s.userId !== id);
          await atomicWriteJson(paths.sessions, sessions);
        }
        return publicUser(next);
      });
    },

    async deleteUser(id) {
      return serialize(async () => {
        if (!users.some((u) => u.id === id)) return false;
        users = users.filter((u) => u.id !== id);
        sessions = sessions.filter((s) => s.userId !== id);
        pats = pats.filter((p) => p.userId !== id);
        userTokens = userTokens.filter((token) => token.userId !== id);
        await atomicWriteJson(paths.users, users);
        await atomicWriteJson(paths.sessions, sessions);
        await atomicWriteJson(paths.pats, pats);
        await saveUserTokens();
        return true;
      });
    },

    async createSession(user, provider, ttlMs = DEFAULT_SESSION_TTL_MS) {
      const token = randomBytes(32).toString("base64url");
      const hash = sha256Hex(token);
      const timestamp = new Date(now()).toISOString();
      const expiresAt = new Date(now() + ttlMs).toISOString();
      await serialize(async () => {
        const owner = findById(user.id);
        if (!owner || owner.disabled) {
          throw new Error("Account is no longer active");
        }
        pruneExpiredSessions();
        const record: SessionRecord = {
          id: randomUUID(),
          hash,
          userId: owner.id,
          provider,
          groups: [...user.groups],
          created: timestamp,
          expiresAt,
          lastSeen: timestamp,
        };
        sessions = [...sessions, record];
        await atomicWriteJson(paths.sessions, sessions);
      });
      return { token, expiresAt };
    },

    async resolveSession(token) {
      if (!token) return undefined;
      const hash = sha256Hex(token);
      const current = now();
      const found = sessions.find((s) => s.hash === hash);
      if (!found) return undefined;
      if (Date.parse(found.expiresAt) <= current) {
        await serialize(async () => {
          if (pruneExpiredSessions())
            await atomicWriteJson(paths.sessions, sessions);
        });
        return undefined;
      }
      const owner = findById(found.userId);
      if (!owner || owner.disabled) return undefined;
      return {
        ...toUserInfo(owner, found.provider, found.groups),
        sessionHash: found.hash,
      };
    },

    async revokeSession(token) {
      if (!token) return;
      const hash = sha256Hex(token);
      await serialize(async () => {
        const before = sessions.length;
        sessions = sessions.filter((s) => s.hash !== hash);
        if (sessions.length !== before)
          await atomicWriteJson(paths.sessions, sessions);
      });
    },

    async revokeUserSessions(userId) {
      await serialize(async () => {
        const before = sessions.length;
        sessions = sessions.filter((s) => s.userId !== userId);
        if (sessions.length !== before)
          await atomicWriteJson(paths.sessions, sessions);
      });
    },

    async createPat(input) {
      const label = input.label.trim();
      if (!label) throw new Error("Token label is required");
      const rawSecret = randomBytes(32).toString("base64url");
      const token = `${PAT_PREFIX}${rawSecret}`;
      const prefix = token.slice(0, PAT_PREFIX.length + 6);
      const hash = sha256Hex(token);
      const timestamp = new Date(now()).toISOString();
      const scopes = input.scopes
        ?.map((s) => ({
          scope: s.scope.trim(),
          rights: [...new Set(s.rights.map((r) => r.trim()).filter(Boolean))],
        }))
        .filter((s) => s.scope && s.rights.length > 0);
      const record: PatRecord = {
        id: randomUUID(),
        prefix,
        hash,
        userId: input.user.id,
        label,
        ...(scopes && scopes.length > 0 ? { scopes } : {}),
        created: timestamp,
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
        ...(input.user.groups.length > 0
          ? { sessionGroups: [...input.user.groups] }
          : {}),
      };
      await serialize(async () => {
        const owner = findById(input.user.id);
        if (!owner || owner.disabled)
          throw new Error("Account is no longer active");
        pats = [...pats, record];
        await atomicWriteJson(paths.pats, pats);
      });
      return { pat: publicPat(record), token };
    },

    listPats(userId) {
      return pats
        .filter((p) => !p.revoked && (!userId || p.userId === userId))
        .map(publicPat);
    },

    async resolvePat(token) {
      if (!token.startsWith(PAT_PREFIX)) return undefined;
      const hash = sha256Hex(token);
      const found = pats.find((p) => !p.revoked && p.hash === hash);
      if (!found) return undefined;
      if (found.expiresAt && Date.parse(found.expiresAt) <= now())
        return undefined;
      const owner = findById(found.userId);
      if (!owner || owner.disabled) return undefined;
      const user = toUserInfo(owner, "pat", found.sessionGroups ?? []);
      const lastUsed = new Date(now()).toISOString();
      await serialize(async () => {
        pats = pats.map((p) => (p.id === found.id ? { ...p, lastUsed } : p));
        await atomicWriteJson(paths.pats, pats);
      });
      return { pat: publicPat({ ...found, lastUsed }), user };
    },

    isSessionActive(tokenHash) {
      const found = sessions.find((s) => s.hash === tokenHash);
      if (!found) return false;
      if (Date.parse(found.expiresAt) <= now()) return false;
      const owner = findById(found.userId);
      if (!owner || owner.disabled) return false;
      return true;
    },

    isPatActive(id) {
      const found = pats.find((p) => p.id === id && !p.revoked);
      if (!found) return false;
      if (found.expiresAt && Date.parse(found.expiresAt) <= now()) return false;
      const owner = findById(found.userId);
      if (!owner || owner.disabled) return false;
      return true;
    },

    async revokePat(id, actorUserId) {
      return serialize(async () => {
        const found = pats.find((p) => p.id === id && !p.revoked);
        if (!found) return false;
        if (actorUserId && found.userId !== actorUserId) return false;
        pats = pats.map((p) => (p.id === id ? { ...p, revoked: true } : p));
        await atomicWriteJson(paths.pats, pats);
        return true;
      });
    },

    async revokeUserPats(userId) {
      return serialize(async () => {
        let changed = false;
        pats = pats.map((p) => {
          if (p.userId === userId && !p.revoked) {
            changed = true;
            return { ...p, revoked: true };
          }
          return p;
        });
        if (changed) await atomicWriteJson(paths.pats, pats);
      });
    },
  };
}
