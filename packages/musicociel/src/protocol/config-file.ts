import type { ServerUiOverride } from "./ui-config.types.js";

/** SMTP server configuration as written in config.yml. */
export interface SmtpFileConfig {
  /** SMTP server hostname. */
  host: string;
  /**
   * SMTP server port.
   * @minimum 1
   * @maximum 65535
   * @type integer
   */
  port: number;
  /** Use a direct TLS connection. */
  secure?: boolean;
  /** Require TLS before authentication or message submission. */
  requireTls?: boolean;
  /** SMTP authentication user name. */
  user?: string;
  /** Path to the file containing exactly the SMTP password. */
  passwordFile?: string;
  /** RFC 5322 sender address used for outgoing mail. */
  from: string;
}

/** Git LFS object limits. */
export interface LfsFileConfig {
  /**
   * Maximum accepted LFS object size in bytes.
   * @minimum 1
   * @type integer
   */
  maxObjectBytes?: number;
}

/** Claim names used in OIDC ID tokens and user-info responses. */
export interface OidcClaimsFileConfig {
  id?: string;
  name?: string;
  email?: string;
  groups?: string;
}

/** Mapping from OIDC provider group names to Musicociel group identifiers. */
export interface OidcGroupMapping {
  [providerGroup: string]: string;
}

/** OpenID Connect provider configuration as written in config.yml. */
export interface OidcProviderFileConfig {
  /** Stable provider identifier used in rights and callback URLs. */
  id: string;
  /** Human-readable provider name shown in the sign-in UI. */
  name?: string;
  /** OIDC issuer URL. */
  issuer: string;
  /** OIDC client identifier. */
  clientId: string;
  /** Path to the file containing exactly the client secret. */
  clientSecretFile?: string;
  /** Requested OIDC scopes. */
  scopes?: string[];
  /** Claim names for identity attributes. */
  claims?: OidcClaimsFileConfig;
  /** Mapping from provider groups to Musicociel groups. */
  groupMapping?: OidcGroupMapping;
}

export interface AuthFileConfig {
  /** Configured OpenID Connect providers. */
  oidc?: OidcProviderFileConfig[];
}

export type PeerRole = "standalone" | "primary" | "local";

/** A venue server accepted by a primary server. */
export interface PeerVenueFileConfig {
  /** Stable venue identifier. */
  id: string;
  /** Path to the file containing the hexadecimal SHA-256 of the venue token. */
  tokenHashFile: string;
  /** Addresses or CIDR ranges from which this venue may connect. */
  allowedIps?: string[];
}

/** Peer synchronization configuration as written in config.yml. */
export interface PeerFileConfig {
  /** Role of this server in peer synchronization. */
  role?: PeerRole;
  /** Stable identifier of this server or venue. */
  id?: string;
  /** Public URL of the primary server. */
  primaryUrl?: string;
  /** Path to the file containing exactly the local peer token. */
  tokenFile?: string;
  /** Venue servers accepted when this server is the primary. */
  peers?: PeerVenueFileConfig[];
  /**
   * Peer synchronization interval in seconds.
   * @minimum 5
   * @type integer
   */
  syncIntervalSec?: number;
  /** Allow an http:// primary URL when the underlying link is already encrypted. */
  allowHttp?: boolean;
}

/** Server configuration read from config.yml. */
export interface ConfigFile {
  /** Public HTTP or HTTPS URL at which users reach this server. */
  publicUrl?: string;
  /** Inline UI feature overrides. Features may only be disabled, not enabled. */
  ui?: ServerUiOverride;
  /** Trust X-Forwarded-For and X-Forwarded-Proto from the immediate reverse proxy. */
  trustProxy?: boolean;
  /** Path to the file containing at least 64 hexadecimal cookie-secret characters. */
  cookieSecretFile?: string;
  /** SMTP server used for account email. */
  smtp?: SmtpFileConfig;
  /** Git LFS object limits. */
  lfs?: LfsFileConfig;
  /** Authentication providers. */
  auth?: AuthFileConfig;
  /** Peer synchronization configuration. */
  peer?: PeerFileConfig;
}
