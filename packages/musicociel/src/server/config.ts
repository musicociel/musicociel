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

export interface ServerConfig {
  publicUrl?: string;
  ui?: string;
  trustProxy?: boolean;
  /** Absolute path; the key is generated in the data directory without it. */
  cookieSecretFile?: string;
  smtp?: SmtpConfig;
  auth: {
    oidc: OidcProviderConfig[];
  };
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
  const authObj =
    root.auth && typeof root.auth === "object"
      ? (root.auth as Record<string, unknown>)
      : undefined;
  const rawOidc = Array.isArray(authObj?.oidc) ? authObj.oidc : [];
  const oidc = (
    await Promise.all(rawOidc.map((raw) => parseOidcProvider(raw, dataDir)))
  ).filter((item): item is OidcProviderConfig => item !== undefined);
  return {
    ...(publicUrl ? { publicUrl } : {}),
    ...(ui ? { ui } : {}),
    trustProxy,
    ...(cookieSecretFile
      ? { cookieSecretFile: resolve(dataDir, cookieSecretFile) }
      : {}),
    ...(smtp ? { smtp } : {}),
    auth: { oidc },
  };
}
