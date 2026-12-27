import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse } from "yaml";

export interface OidcClaimsConfig {
  id?: string;
  name?: string;
  email?: string;
  groups?: string;
}

export interface OidcProviderConfig {
  id: string;
  name?: string;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  scopes?: string[];
  claims?: OidcClaimsConfig;
  groupMapping?: Record<string, string>;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  requireTls?: boolean;
  user?: string;
  password?: string;
  from: string;
}

export type PeerRole = "standalone" | "primary" | "local";

/** A venue server the primary accepts. */
export interface PeerVenueConfig {
  id: string;
  /** Hexadecimal SHA-256 of the venue's token. */
  tokenHash: string;
  /** Addresses or CIDR ranges it may connect from. */
  allowedIps?: string[];
}

export interface PeerConfig {
  role: PeerRole;
  id?: string;
  primaryUrl?: string;
  /** Local: sent to the primary. */
  token?: string;
  /** Primary: the venues it accepts. */
  peers?: PeerVenueConfig[];
  syncIntervalSec?: number;
  /** Local: accept an `http://` primary, for a link that is already encrypted. */
  allowHttp?: boolean;
}

export interface LfsConfig {
  maxObjectBytes?: number;
}

export interface ServerConfig {
  publicUrl?: string;
  ui?: string;
  trustProxy?: boolean;
  /** Absolute path; the key is generated in the data directory without it. */
  cookieSecretFile?: string;
  smtp?: SmtpConfig;
  lfs?: LfsConfig;
  auth: {
    oidc: OidcProviderConfig[];
  };
  peer?: PeerConfig;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function asStringMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = k.trim();
    const val = asString(v);
    if (key && val) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The file must contain exactly the secret. `path` is relative to the data directory. */
export async function readSecretFile(
  dataDir: string,
  path: string,
  setting: string,
): Promise<string> {
  const file = resolve(dataDir, path);
  let secret: string;
  try {
    secret = await readFile(file, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw new Error(`Cannot read ${setting} "${file}": ${code ?? "error"}`);
  }
  if (!secret) throw new Error(`${setting} "${file}" is empty`);
  return secret;
}

function parseBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  switch (value.trim().toLowerCase()) {
    case "1":
    case "true":
      return true;
    case "0":
    case "false":
      return false;
    default:
      return undefined;
  }
}

function parsePort(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value.trim())
        : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535
    ? parsed
    : undefined;
}

function parsePositiveInteger(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value.trim())
        : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseLfs(raw: unknown): LfsConfig | undefined {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const maxObjectBytes =
    parsePositiveInteger(process.env.MUSICOCIEL_LFS_MAX_OBJECT_BYTES) ??
    parsePositiveInteger(obj.maxObjectBytes ?? obj.max_object_bytes);
  return maxObjectBytes !== undefined ? { maxObjectBytes } : undefined;
}

async function parseSmtp(
  raw: unknown,
  dataDir: string,
): Promise<SmtpConfig | undefined> {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const host = asString(obj.host);
  const port = parsePort(obj.port);
  const secure = parseBoolean(obj.secure) ?? false;
  const requireTls = parseBoolean(obj.requireTls ?? obj.require_tls);
  const user = asString(obj.user);
  const from = asString(obj.from);
  if (!host || !port || !from) return undefined;
  const passwordFile = asString(obj.passwordFile ?? obj.password_file);
  const password = passwordFile
    ? await readSecretFile(dataDir, passwordFile, "smtp.passwordFile")
    : undefined;
  return {
    host,
    port,
    secure,
    ...(requireTls === undefined ? {} : { requireTls }),
    ...(user ? { user } : {}),
    ...(password ? { password } : {}),
    from,
  };
}

async function parseOidcProvider(
  raw: unknown,
  dataDir: string,
): Promise<OidcProviderConfig | undefined> {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const id = asString(obj.id);
  const issuer = asString(obj.issuer);
  const clientId = asString(obj.clientId ?? obj.client_id);
  if (!id || !issuer || !clientId) return undefined;
  const name = asString(obj.name);
  const clientSecretFile = asString(
    obj.clientSecretFile ?? obj.client_secret_file,
  );
  const clientSecret = clientSecretFile
    ? await readSecretFile(
        dataDir,
        clientSecretFile,
        `clientSecretFile of OIDC provider "${id}"`,
      )
    : undefined;
  const scopes = asStringArray(obj.scopes);
  const rawClaims =
    obj.claims && typeof obj.claims === "object"
      ? (obj.claims as Record<string, unknown>)
      : undefined;
  const claimId = rawClaims ? asString(rawClaims.id) : undefined;
  const claimName = rawClaims ? asString(rawClaims.name) : undefined;
  const claimEmail = rawClaims ? asString(rawClaims.email) : undefined;
  const claimGroups = rawClaims ? asString(rawClaims.groups) : undefined;
  const claims =
    claimId || claimName || claimEmail || claimGroups
      ? {
          ...(claimId ? { id: claimId } : {}),
          ...(claimName ? { name: claimName } : {}),
          ...(claimEmail ? { email: claimEmail } : {}),
          ...(claimGroups ? { groups: claimGroups } : {}),
        }
      : undefined;
  const groupMapping = asStringMap(obj.groupMapping ?? obj.group_mapping);
  return {
    id,
    ...(name ? { name } : {}),
    issuer,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    ...(scopes.length > 0 ? { scopes } : {}),
    ...(claims && Object.keys(claims).length > 0 ? { claims } : {}),
    ...(groupMapping ? { groupMapping } : {}),
  };
}

export function normalizePublicUrl(
  raw: string | undefined,
): string | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`publicUrl must use http:// or https:// (got "${raw}")`);
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/u, "");
}

async function parsePeerVenue(
  raw: unknown,
  dataDir: string,
): Promise<PeerVenueConfig> {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const id = asString(obj.id);
  const hashFile = asString(obj.tokenHashFile ?? obj.token_hash_file);
  if (!id || !hashFile)
    throw new Error("Each peer.peers entry needs an id and a tokenHashFile");
  const setting = `tokenHashFile of peer "${id}"`;
  const tokenHash = await readSecretFile(dataDir, hashFile, setting);
  if (!/^[0-9a-f]{64}$/iu.test(tokenHash))
    throw new Error(
      `${setting} must contain only a SHA-256 hash in hexadecimal, without a newline`,
    );
  const allowedIps = obj.allowedIps ?? obj.allowed_ips;
  if (
    allowedIps !== undefined &&
    !(
      Array.isArray(allowedIps) &&
      allowedIps.every((entry) => typeof entry === "string")
    )
  )
    throw new Error(
      `allowedIps of peer "${id}" must be a list of IP addresses or ranges`,
    );
  return { id, tokenHash, ...(allowedIps ? { allowedIps } : {}) };
}

async function parsePeerConfig(
  raw: unknown,
  dataDir: string,
): Promise<PeerConfig | undefined> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const rawRole = asString(obj.role);
  const role: PeerRole =
    rawRole === "primary" || rawRole === "local" || rawRole === "standalone"
      ? rawRole
      : "standalone";
  const id = asString(obj.id);
  const primaryUrl = normalizePublicUrl(
    asString(obj.primaryUrl ?? obj.primary_url),
  );
  const tokenFile = asString(obj.tokenFile ?? obj.token_file);
  const token =
    role === "local" && tokenFile
      ? await readSecretFile(dataDir, tokenFile, "peer.tokenFile")
      : undefined;
  // The primary stores a fast hash, which only protects a long random token.
  if (token && !/^[!-~]{32,}$/u.test(token))
    throw new Error(
      "peer.tokenFile must contain at least 32 characters, without spaces or newlines",
    );
  if (obj.peers !== undefined && !Array.isArray(obj.peers))
    throw new Error("peer.peers must be a list");
  const peers =
    role === "primary" && obj.peers
      ? await Promise.all(
          (obj.peers as unknown[]).map((peer) => parsePeerVenue(peer, dataDir)),
        )
      : undefined;
  const rawInterval = obj.syncIntervalSec ?? obj.sync_interval_sec;
  const syncIntervalSec =
    typeof rawInterval === "number" &&
    Number.isFinite(rawInterval) &&
    rawInterval >= 5
      ? Math.floor(rawInterval)
      : undefined;
  return {
    role,
    ...(id ? { id } : {}),
    ...(primaryUrl ? { primaryUrl } : {}),
    ...(token ? { token } : {}),
    ...(peers ? { peers } : {}),
    ...(syncIntervalSec !== undefined ? { syncIntervalSec } : {}),
    ...((obj.allowHttp ?? obj.allow_http) === true ? { allowHttp: true } : {}),
  };
}

export async function loadServerConfig(dataDir: string): Promise<ServerConfig> {
  const empty: ServerConfig = {
    trustProxy: false,
    auth: { oidc: [] },
  };
  const filePath = join(dataDir, "config.yml");
  let rawText: string;
  try {
    rawText = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  }
  const parsed: unknown = parse(rawText);
  if (!parsed || typeof parsed !== "object") return empty;
  const root = parsed as Record<string, unknown>;
  const publicUrl = normalizePublicUrl(
    asString(root.publicUrl ?? root.public_url),
  );
  const ui = asString(root.ui);
  const rawTrustProxy = root.trustProxy ?? root.trust_proxy;
  const trustProxy = typeof rawTrustProxy === "boolean" ? rawTrustProxy : false;
  const cookieSecretFile = asString(
    root.cookieSecretFile ?? root.cookie_secret_file,
  );
  const smtp = await parseSmtp(root.smtp, dataDir);
  const lfs = parseLfs(root.lfs);
  const authObj =
    root.auth && typeof root.auth === "object"
      ? (root.auth as Record<string, unknown>)
      : undefined;
  const rawOidc = Array.isArray(authObj?.oidc) ? authObj.oidc : [];
  const oidc = (
    await Promise.all(rawOidc.map((raw) => parseOidcProvider(raw, dataDir)))
  ).filter((item): item is OidcProviderConfig => item !== undefined);
  const peer = await parsePeerConfig(root.peer, dataDir);
  return {
    ...(publicUrl ? { publicUrl } : {}),
    ...(ui ? { ui } : {}),
    trustProxy,
    ...(cookieSecretFile
      ? { cookieSecretFile: resolve(dataDir, cookieSecretFile) }
      : {}),
    ...(smtp ? { smtp } : {}),
    ...(lfs ? { lfs } : {}),
    auth: { oidc },
    ...(peer ? { peer } : {}),
  };
}
