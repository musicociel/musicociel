export interface DeviceInfo {
  id: string;
  code: string;
  name: string;
  label?: string;
  created: string;
  lastSeen: string;
}

export interface LinkedOidcIdentity {
  provider: string;
  subject: string;
  username?: string;
  email?: string;
  linkedAt: string;
}

export interface UserInfo {
  id: string;
  name: string;
  email?: string;
  localUsername?: string;
  identities: LinkedOidcIdentity[];
  /** Provider-scoped OIDC groups (e.g. `oidc:<provider>:<group>`) and mapped app groups from the active login session. */
  groups: string[];
  provider?: string;
}

export interface AccountUserInfo {
  id: string;
  name: string;
  email?: string;
  localUsername?: string;
  identities: LinkedOidcIdentity[];
  disabled?: boolean;
  created: string;
  updated: string;
}

/** @deprecated Alias kept for compatibility; use AccountUserInfo. */
export type LocalUserInfo = AccountUserInfo;

export interface PatScope {
  scope: string;
  rights: string[];
}

export interface PatInfo {
  id: string;
  prefix: string;
  userId: string;
  label: string;
  scopes?: PatScope[];
  created: string;
  expiresAt?: string;
  lastUsed?: string;
  revoked?: boolean;
}

export interface OidcProviderSummary {
  id: string;
  name: string;
}

export interface GroupInfo {
  id: string;
  name: string;
  members: string[];
  memberExpiries?: Record<string, string>;
  created: string;
}

export type LinkTarget = "any" | "user" | "device";

export const MAX_LINK_GRANTS = 16;
export const MAX_LINK_GROUPS = 16;

export interface Principal {
  device?: DeviceInfo;
  /** Internal token digest captured at authentication time to invalidate rotated tokens. */
  readonly deviceTokenHash?: string;
  user?: UserInfo;
  /** Internal session token digest captured at authentication time to invalidate revoked sessions. */
  readonly sessionTokenHash?: string;
  /** PAT identifier when authenticated with a Personal Access Token (scoped or unscoped). */
  readonly patId?: string;
  /** Optional scope restriction when authenticated with a scoped Personal Access Token. */
  readonly patScopes?: readonly PatScope[];
}

export function deviceSubject(deviceId: string): string {
  return `device:${deviceId}`;
}

export function userSubject(userId: string): string {
  return `user:${userId}`;
}

export function groupSubject(groupId: string): string {
  return `group:${groupId}`;
}

export function oidcGroupId(providerId: string, groupName: string): string {
  return `oidc:${providerId}:${groupName}`;
}

export function isDeviceSubject(subject: string): boolean {
  return subject.startsWith("device:") && subject.length > "device:".length;
}

export function isUserSubject(subject: string): boolean {
  return subject.startsWith("user:") && subject.length > "user:".length;
}

export function isGroupSubject(subject: string): boolean {
  return subject.startsWith("group:") && subject.length > "group:".length;
}

export interface TokenStore {
  get(): Promise<string | undefined>;
  set(token: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  private token: string | undefined;
  async get() {
    return this.token;
  }
  async set(token: string) {
    this.token = token;
  }
  async clear() {
    this.token = undefined;
  }
}
