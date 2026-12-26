import { readFile } from "node:fs/promises";
import { join } from "node:path";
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
  from: string;
}

export interface ServerConfig {
  publicUrl?: string;
  ui?: string;
  trustProxy?: boolean;
  smtp?: SmtpConfig;
  admins: string[];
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

function envSecretForProvider(id: string): string | undefined {
  const normalized = id.replace(/[^a-zA-Z0-9]+/gu, "_").toUpperCase();
  const value = process.env[`MUSICOCIEL_OIDC_${normalized}_CLIENT_SECRET`];
  return value?.trim() || undefined;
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

function parseSmtp(raw: unknown): SmtpConfig | undefined {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const host = asString(process.env.MUSICOCIEL_SMTP_HOST) ?? asString(obj.host);
  const port =
    parsePort(process.env.MUSICOCIEL_SMTP_PORT) ?? parsePort(obj.port);
  const secure =
    parseBoolean(process.env.MUSICOCIEL_SMTP_SECURE) ??
    parseBoolean(obj.secure) ??
    false;
  const requireTls =
    parseBoolean(process.env.MUSICOCIEL_SMTP_REQUIRE_TLS) ??
    parseBoolean(obj.requireTls ?? obj.require_tls);
  const user = asString(process.env.MUSICOCIEL_SMTP_USER) ?? asString(obj.user);
  const from = asString(process.env.MUSICOCIEL_SMTP_FROM) ?? asString(obj.from);
  if (!host || !port || !from) return undefined;
  return {
    host,
    port,
    secure,
    ...(requireTls === undefined ? {} : { requireTls }),
    ...(user ? { user } : {}),
    from,
  };
}

function parseOidcProvider(raw: unknown): OidcProviderConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const id = asString(obj.id);
  const issuer = asString(obj.issuer);
  const clientId = asString(obj.clientId ?? obj.client_id);
  if (!id || !issuer || !clientId) return undefined;
  const name = asString(obj.name);
  const clientSecret =
    asString(obj.clientSecret ?? obj.client_secret) ?? envSecretForProvider(id);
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
    admins: [],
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
  const smtp = parseSmtp(root.smtp);
  const admins = asStringArray(root.admins);
  const authObj =
    root.auth && typeof root.auth === "object"
      ? (root.auth as Record<string, unknown>)
      : undefined;
  const rawOidc = Array.isArray(authObj?.oidc) ? authObj.oidc : [];
  const oidc = rawOidc
    .map(parseOidcProvider)
    .filter((item): item is OidcProviderConfig => item !== undefined);
  return {
    ...(publicUrl ? { publicUrl } : {}),
    ...(ui ? { ui } : {}),
    trustProxy,
    ...(smtp ? { smtp } : {}),
    admins,
    auth: { oidc },
  };
}
