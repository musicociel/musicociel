import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LocalUserInfo, PatInfo, PatScope, UserInfo } from "./index.js";

export const SESSION_COOKIE_NAME = "musicociel_session";
export const PAT_PREFIX = "mcpat_";
const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

interface LocalUserRecord extends LocalUserInfo {
  passwordHash: string;
}

interface SessionRecord {
  id: string;
  hash: string;
  user: UserInfo;
  provider: string;
  created: string;
  expiresAt: string;
  lastSeen: string;
}

interface PatRecord extends PatInfo {
  hash: string;
  userSnapshot?: UserInfo;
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

function publicUser(record: LocalUserRecord): LocalUserInfo {
  return {
    id: record.id,
    name: record.name,
    ...(record.email ? { email: record.email } : {}),
    groups: [...record.groups],
    ...(record.disabled ? { disabled: true } : {}),
    created: record.created,
    updated: record.updated,
  };
}

function toUserInfo(record: LocalUserRecord): UserInfo {
  return {
    id: record.id,
    name: record.name,
    ...(record.email ? { email: record.email } : {}),
    groups: [...record.groups],
    provider: "local",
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
  options: { secure?: boolean; maxAgeSeconds?: number } = {},
): string {
  const maxAge =
    options.maxAgeSeconds ?? Math.floor(DEFAULT_SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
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
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const value = part.slice(eq + 1).trim();
    if (!value) return undefined;
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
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

export interface AccountStore {
  hasLocalUsers(): boolean;
  listUsers(): LocalUserInfo[];
  getUser(id: string): LocalUserInfo | undefined;
  createUser(input: {
    id: string;
    name?: string;
    email?: string;
    password: string;
    groups?: string[];
  }): Promise<LocalUserInfo>;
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
      groups?: string[];
      disabled?: boolean;
    },
  ): Promise<LocalUserInfo | undefined>;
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
  };

  let users = await readJsonArray<LocalUserRecord>(paths.users);
  let sessions = await readJsonArray<SessionRecord>(paths.sessions);
  let pats = await readJsonArray<PatRecord>(paths.pats);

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

  return {
    hasLocalUsers() {
      return users.some((u) => !u.disabled);
    },

    listUsers() {
      return users.map(publicUser);
    },

    getUser(id) {
      const normalized = normalizeUsername(id);
      const found = users.find((u) => u.id === normalized);
      return found ? publicUser(found) : undefined;
    },

    async createUser(input) {
      const id = normalizeUsername(input.id);
      if (!isValidUsername(id)) {
        throw new Error(
          "Username must be 1–63 lowercase letters, digits, '.', '_' or '-'",
        );
      }
      const passwordHash = await hashPassword(input.password);
      return serialize(async () => {
        if (users.some((u) => u.id === id)) {
          throw new Error(`User "${id}" already exists`);
        }
        const timestamp = new Date(now()).toISOString();
        const groups = [
          ...new Set((input.groups ?? []).map((g) => g.trim()).filter(Boolean)),
        ];
        const record: LocalUserRecord = {
          id,
          name: input.name?.trim() || id,
          ...(input.email?.trim() ? { email: input.email.trim() } : {}),
          passwordHash,
          groups,
          created: timestamp,
          updated: timestamp,
        };
        users = [...users, record];
        await atomicWriteJson(paths.users, users);
        return publicUser(record);
      });
    },

    async verifyLocalCredentials(username, password) {
      const id = normalizeUsername(username);
      const found = users.find((u) => u.id === id);
      if (!found || found.disabled) {
        // Run dummy scrypt to reduce timing discrepancy on unknown usernames.
        await scryptAsync(password, Buffer.alloc(16, 1));
        return undefined;
      }
      const ok = await verifyPasswordHash(password, found.passwordHash);
      if (!ok) return undefined;
      const latest = users.find((u) => u.id === id);
      if (
        !latest ||
        latest.disabled ||
        latest.passwordHash !== found.passwordHash
      )
        return undefined;
      return toUserInfo(latest);
    },

    async setPassword(id, password) {
      const normalized = normalizeUsername(id);
      const passwordHash = await hashPassword(password);
      return serialize(async () => {
        const current = users.find((u) => u.id === normalized);
        if (!current) return false;
        const updated: LocalUserRecord = {
          ...current,
          passwordHash,
          updated: new Date(now()).toISOString(),
        };
        users = users.map((u) => (u.id === normalized ? updated : u));
        await atomicWriteJson(paths.users, users);
        // Revoke existing sessions on password change.
        sessions = sessions.filter((s) => s.user.id !== normalized);
        await atomicWriteJson(paths.sessions, sessions);
        return true;
      });
    },

    async updateUser(id, patch) {
      const normalized = normalizeUsername(id);
      return serialize(async () => {
        const current = users.find((u) => u.id === normalized);
        if (!current) return undefined;
        const next: LocalUserRecord = {
          id: current.id,
          name:
            patch.name !== undefined
              ? patch.name.trim() || current.id
              : current.name,
          passwordHash: current.passwordHash,
          groups:
            patch.groups !== undefined
              ? [...new Set(patch.groups.map((g) => g.trim()).filter(Boolean))]
              : [...current.groups],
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
        const nextDisabled =
          patch.disabled !== undefined ? patch.disabled : current.disabled;
        if (nextDisabled) next.disabled = true;
        users = users.map((u) => (u.id === normalized ? next : u));
        await atomicWriteJson(paths.users, users);
        if (next.disabled) {
          sessions = sessions.filter((s) => s.user.id !== normalized);
          await atomicWriteJson(paths.sessions, sessions);
        }
        return publicUser(next);
      });
    },

    async deleteUser(id) {
      const normalized = normalizeUsername(id);
      return serialize(async () => {
        if (!users.some((u) => u.id === normalized)) return false;
        users = users.filter((u) => u.id !== normalized);
        sessions = sessions.filter((s) => s.user.id !== normalized);
        pats = pats.filter((p) => p.userId !== normalized);
        await atomicWriteJson(paths.users, users);
        await atomicWriteJson(paths.sessions, sessions);
        await atomicWriteJson(paths.pats, pats);
        return true;
      });
    },

    async createSession(user, provider, ttlMs = DEFAULT_SESSION_TTL_MS) {
      const token = randomBytes(32).toString("base64url");
      const hash = sha256Hex(token);
      const timestamp = new Date(now()).toISOString();
      const expiresAt = new Date(now() + ttlMs).toISOString();
      await serialize(async () => {
        pruneExpiredSessions();
        const record: SessionRecord = {
          id: randomUUID(),
          hash,
          user: {
            id: user.id,
            name: user.name,
            ...(user.email ? { email: user.email } : {}),
            groups: [...user.groups],
            provider,
          },
          provider,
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
      if (found.provider === "local") {
        const local = users.find((u) => u.id === found.user.id);
        if (!local || local.disabled) return undefined;
        return toUserInfo(local);
      }
      return {
        ...found.user,
        groups: [...found.user.groups],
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
        sessions = sessions.filter((s) => s.user.id !== userId);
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
        ...(input.user.provider !== "local"
          ? {
              userSnapshot: {
                id: input.user.id,
                name: input.user.name,
                ...(input.user.email ? { email: input.user.email } : {}),
                groups: [...input.user.groups],
                ...(input.user.provider
                  ? { provider: input.user.provider }
                  : {}),
              },
            }
          : {}),
      };
      await serialize(async () => {
        if (input.user.provider === "local") {
          const owner = users.find((u) => u.id === input.user.id);
          if (!owner || owner.disabled)
            throw new Error("Account is no longer active");
        }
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
      const local = users.find((u) => u.id === found.userId);
      let user: UserInfo;
      if (local) {
        if (local.disabled) return undefined;
        user = toUserInfo(local);
      } else if (found.userSnapshot) {
        user = {
          ...found.userSnapshot,
          groups: [...found.userSnapshot.groups],
        };
      } else {
        user = { id: found.userId, name: found.userId, groups: [] };
      }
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
      if (found.provider === "local") {
        const current = users.find((u) => u.id === found.user.id);
        if (!current || current.disabled) return false;
      }
      return true;
    },

    isPatActive(id) {
      const found = pats.find((p) => p.id === id && !p.revoked);
      if (!found) return false;
      if (found.expiresAt && Date.parse(found.expiresAt) <= now()) return false;
      const local = users.find((u) => u.id === found.userId);
      if (local && local.disabled) return false;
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
