import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import type {
  ConfigFile,
  OidcProviderFileConfig,
  PeerFileConfig,
  PeerRole as ConfigFilePeerRole,
  PeerVenueFileConfig,
  SmtpFileConfig,
} from "../protocol/config-file.js";
import { validateConfigFile as validateConfigFileSchema } from "../protocol/schema-validators.generated.js";
import { validated } from "../protocol/schema-validation.js";
import type { ServerUiOverride } from "../protocol/ui-config.js";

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

export type PeerRole = ConfigFilePeerRole;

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
  ui?: ServerUiOverride;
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

function asString(value: string | undefined): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: string[] | undefined): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => item.trim()).filter(Boolean);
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

function parsePositiveInteger(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value.trim())
        : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseLfs(raw: ConfigFile["lfs"]): LfsConfig | undefined {
  const maxObjectBytes =
    parsePositiveInteger(process.env.MUSICOCIEL_LFS_MAX_OBJECT_BYTES) ??
    raw?.maxObjectBytes;
  return maxObjectBytes !== undefined ? { maxObjectBytes } : undefined;
}

async function parseSmtp(
  raw: SmtpFileConfig | undefined,
  dataDir: string,
): Promise<SmtpConfig | undefined> {
  if (!raw) return undefined;
  const host = asString(raw.host);
  const user = asString(raw.user);
  const from = asString(raw.from);
  if (!host || !from) throw new Error("smtp host and from must not be empty");
  const passwordFile = asString(raw.passwordFile);
  const password = passwordFile
    ? await readSecretFile(dataDir, passwordFile, "smtp.passwordFile")
    : undefined;
  return {
    host,
    port: raw.port,
    secure: raw.secure ?? false,
    ...(raw.requireTls === undefined ? {} : { requireTls: raw.requireTls }),
    ...(user ? { user } : {}),
    ...(password ? { password } : {}),
    from,
  };
}

async function parseOidcProvider(
  raw: OidcProviderFileConfig,
  dataDir: string,
): Promise<OidcProviderConfig> {
  const id = asString(raw.id);
  const issuer = asString(raw.issuer);
  const clientId = asString(raw.clientId);
  if (!id || !issuer || !clientId)
    throw new Error("OIDC provider id, issuer and clientId must not be empty");
  const name = asString(raw.name);
  const clientSecretFile = asString(raw.clientSecretFile);
  const clientSecret = clientSecretFile
    ? await readSecretFile(
        dataDir,
        clientSecretFile,
        `clientSecretFile of OIDC provider "${id}"`,
      )
    : undefined;
  const scopes = asStringArray(raw.scopes);
  const claimId = asString(raw.claims?.id);
  const claimName = asString(raw.claims?.name);
  const claimEmail = asString(raw.claims?.email);
  const claimGroups = asString(raw.claims?.groups);
  const claims =
    claimId || claimName || claimEmail || claimGroups
      ? {
          ...(claimId ? { id: claimId } : {}),
          ...(claimName ? { name: claimName } : {}),
          ...(claimEmail ? { email: claimEmail } : {}),
          ...(claimGroups ? { groups: claimGroups } : {}),
        }
      : undefined;
  const groupMappingEntries = Object.entries(raw.groupMapping ?? {})
    .map(([key, value]) => [key.trim(), value.trim()] as const)
    .filter(([key, value]) => key && value);
  const groupMapping = groupMappingEntries.length
    ? Object.fromEntries(groupMappingEntries)
    : undefined;
  return {
    id,
    ...(name ? { name } : {}),
    issuer,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    ...(scopes.length > 0 ? { scopes } : {}),
    ...(claims ? { claims } : {}),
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
  raw: PeerVenueFileConfig,
  dataDir: string,
): Promise<PeerVenueConfig> {
  const id = asString(raw.id);
  const hashFile = asString(raw.tokenHashFile);
  if (!id || !hashFile)
    throw new Error("Each peer.peers entry needs an id and a tokenHashFile");
  const setting = `tokenHashFile of peer "${id}"`;
  const tokenHash = await readSecretFile(dataDir, hashFile, setting);
  if (!/^[0-9a-f]{64}$/iu.test(tokenHash))
    throw new Error(
      `${setting} must contain only a SHA-256 hash in hexadecimal, without a newline`,
    );
  return {
    id,
    tokenHash,
    ...(raw.allowedIps ? { allowedIps: raw.allowedIps } : {}),
  };
}

async function parsePeerConfig(
  raw: PeerFileConfig | undefined,
  dataDir: string,
): Promise<PeerConfig | undefined> {
  if (!raw) return undefined;
  const role: PeerRole = raw.role ?? "standalone";
  const id = asString(raw.id);
  const primaryUrl = normalizePublicUrl(raw.primaryUrl);
  const tokenFile = asString(raw.tokenFile);
  const token =
    role === "local" && tokenFile
      ? await readSecretFile(dataDir, tokenFile, "peer.tokenFile")
      : undefined;
  // The primary stores a fast hash, which only protects a long random token.
  if (token && !/^[!-~]{32,}$/u.test(token))
    throw new Error(
      "peer.tokenFile must contain at least 32 characters, without spaces or newlines",
    );
  const peers =
    role === "primary" && raw.peers
      ? await Promise.all(
          raw.peers.map((peer) => parsePeerVenue(peer, dataDir)),
        )
      : undefined;
  return {
    role,
    ...(id ? { id } : {}),
    ...(primaryUrl ? { primaryUrl } : {}),
    ...(token ? { token } : {}),
    ...(peers ? { peers } : {}),
    ...(raw.syncIntervalSec !== undefined
      ? { syncIntervalSec: Math.floor(raw.syncIntervalSec) }
      : {}),
    ...(raw.allowHttp === true ? { allowHttp: true } : {}),
  };
}

export function validateConfigFile(value: unknown): ConfigFile {
  return validated<ConfigFile>(value, validateConfigFileSchema, "config.yml");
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
  if (parsed === null || parsed === undefined) return empty;
  if (
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    typeof (parsed as { ui?: unknown }).ui === "string"
  )
    throw new Error(
      "config.yml ui must now be an inline object; move the ui.yml contents under ui:",
    );
  const root = validateConfigFile(parsed);
  const publicUrl = normalizePublicUrl(root.publicUrl);
  const smtp = await parseSmtp(root.smtp, dataDir);
  const lfs = parseLfs(root.lfs);
  const oidc = await Promise.all(
    (root.auth?.oidc ?? []).map((provider) =>
      parseOidcProvider(provider, dataDir),
    ),
  );
  const peer = await parsePeerConfig(root.peer, dataDir);
  return {
    ...(publicUrl ? { publicUrl } : {}),
    ...(root.ui ? { ui: root.ui } : {}),
    trustProxy: root.trustProxy === true,
    ...(root.cookieSecretFile
      ? { cookieSecretFile: resolve(dataDir, root.cookieSecretFile) }
      : {}),
    ...(smtp ? { smtp } : {}),
    ...(lfs ? { lfs } : {}),
    auth: { oidc },
    ...(peer ? { peer } : {}),
  };
}
