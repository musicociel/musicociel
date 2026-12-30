export const AUTH_METHOD_SCOPE = "auth";
export const AUTH_LOCAL_PASSWORD_ROLE = "localPassword";
export const AUTH_OIDC_SIGN_IN_ROLE = "signIn";
export const AUTH_OIDC_SCOPE_PREFIX = "auth:oidc:";
export const ELEVATION_TTL_MS = 10 * 60 * 1000;

export function oidcSignInScope(providerId: string): string {
  return `${AUTH_OIDC_SCOPE_PREFIX}${providerId}`;
}

export function isAuthMethodScope(scope: string): boolean {
  return (
    scope === AUTH_METHOD_SCOPE || scope.startsWith(AUTH_OIDC_SCOPE_PREFIX)
  );
}

export function isElevatedUser(
  user: Pick<UserInfo, "elevatedUntil"> | undefined,
  nowMs = Date.now(),
): boolean {
  return Boolean(user?.elevatedUntil && Date.parse(user.elevatedUntil) > nowMs);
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
  emailVerified?: boolean;
  localUsername?: string;
  identities: LinkedOidcIdentity[];
  groups: string[];
  provider?: string;
  sessionHash?: string;
  elevatedUntil?: string;
}

export interface AccountUserInfo {
  id: string;
  name: string;
  email?: string;
  emailVerified?: boolean;
  localUsername?: string;
  identities: LinkedOidcIdentity[];
  disabled?: boolean;
  created: string;
  updated: string;
}

export interface DeviceInfo {
  id: string;
  code: string;
  label: string;
  created: string;
  lastSeen: string;
  paired: boolean;
}

export interface PasswordPolicy {
  minLength: number;
  requireLowercase: boolean;
  requireUppercase: boolean;
  requireDigit: boolean;
  requireSymbol: boolean;
}

export const defaultPasswordPolicy: PasswordPolicy = {
  minLength: 8,
  requireLowercase: false,
  requireUppercase: false,
  requireDigit: false,
  requireSymbol: false,
};

export function normalizePasswordPolicy(
  input: Partial<PasswordPolicy> | undefined,
): PasswordPolicy {
  const minLength = input?.minLength;
  return {
    minLength:
      typeof minLength === "number" && Number.isInteger(minLength)
        ? Math.min(Math.max(minLength, 1), 128)
        : defaultPasswordPolicy.minLength,
    requireLowercase: input?.requireLowercase === true,
    requireUppercase: input?.requireUppercase === true,
    requireDigit: input?.requireDigit === true,
    requireSymbol: input?.requireSymbol === true,
  };
}

export function validatePasswordPolicy(
  password: string,
  input: Partial<PasswordPolicy> | undefined,
): void {
  const policy = normalizePasswordPolicy(input);
  if (password.length < policy.minLength) {
    throw new Error(
      `Password must be at least ${String(policy.minLength)} characters`,
    );
  }
  if (policy.requireLowercase && !/\p{Ll}/u.test(password)) {
    throw new Error("Password must include a lowercase letter");
  }
  if (policy.requireUppercase && !/\p{Lu}/u.test(password)) {
    throw new Error("Password must include an uppercase letter");
  }
  if (policy.requireDigit && !/\d/u.test(password)) {
    throw new Error("Password must include a digit");
  }
  if (policy.requireSymbol && !/[^\p{Lu}\p{Ll}\d\s]/u.test(password)) {
    throw new Error("Password must include a symbol");
  }
}

export interface PassGrant {
  scope: string;
  roles: string[];
}

export interface PassInfo {
  linkId: string;
  label: string;
  grants: PassGrant[];
  expires: string;
}

export interface GroupInfo {
  id: string;
  name: string;
  members: string[];
  created: string;
}

export interface PatScope {
  scope: string;
  rights: string[];
}

export type GrantLevel = "ordinary" | "admin";

export interface ManagedPassInfo {
  id: string;
  label: string;
  secret?: string;
  grants: PassGrant[];
  level?: GrantLevel;
  expires: string;
  disabled: boolean;
  created: string;
  createdBy: string;
}

export interface AccessLock {
  id: string;
  scope?: string;
  role?: string;
  subject?: string;
  created: string;
  createdBy: string;
}

export interface AccessLockInput {
  scope?: string;
  role?: string;
  subject?: string;
}

export interface OidcProviderSummary {
  id: string;
  name: string;
}

export interface PatInfo {
  id: string;
  userId: string;
  userName?: string;
  label: string;
  prefix: string;
  scopes?: PatScope[];
  created: string;
  expiresAt?: string;
  lastUsed?: string;
  revoked?: boolean;
}

export * from "./pagination.js";
export type { DirectoryEntry, DirectoryKind } from "./directory.js";
export { safeSameOriginUrl } from "./return-to.js";

export interface Principal {
  user?: UserInfo;
  device?: DeviceInfo;
  deviceTokenHash?: string;
  passes?: PassInfo[];
  patId?: string;
  patScopes?: PatScope[];
}

export interface RoleTierSpec {
  /** Ordered from lowest to highest; each role implies all lower roles in this array. */
  ordered?: readonly string[];
  /** Flat (non-hierarchical) roles/capabilities valid for this scope prefix. */
  flat?: readonly string[];
  /** Optional explicit role implication map (e.g. `{ git_push: ["git_pull"] }`). */
  implies?: Readonly<Record<string, readonly string[]>>;
  /** Role that manages access on this scope (defaults to highest ordered role). */
  manageRole?: string;
  /** Whether the global admin role implies all roles in this scope (default true). */
  adminImplies?: boolean;
}

export interface AuthPolicy {
  /** Map from scope key ("server") or prefix ("library:", "session:") to its RoleTierSpec. */
  roles: Record<string, RoleTierSpec>;
  /** Single global admin (scope, role) for auth management and last-admin protection. */
  admin: { scope: string; role: string };
  /** Predicate: which (scope, role) pairs may ever be used through a personal access token. */
  patAllowed: (scope: string, role: string) => boolean;
  /** Optional hook: whether actor can assign a grant to targetSubject (e.g. gating `anonymous`). */
  canAssignSubject?: (
    actor: Principal,
    targetSubject: string,
    scope: string,
    role: string,
    can: (principal: Principal, scope: string, role: string) => boolean,
  ) => boolean;
  /** Optional dynamic permission hook (e.g. booth operator rule). */
  dynamicCan?: (
    principal: Principal,
    scope: string,
    role: string,
    baseCan: (principal: Principal, scope: string, role: string) => boolean,
    can: (principal: Principal, scope: string, role: string) => boolean,
  ) => boolean;
}

export function deviceCode(clientId: string): string {
  const clean = clientId.replace(/[^a-zA-Z0-9]/gu, "").toUpperCase();
  const padded = (clean + "000000").slice(0, 6);
  return `${padded.slice(0, 4)}-${padded.slice(4, 6)}`;
}

export function userSubject(userId: string): string {
  return `user:${userId}`;
}

export function deviceSubject(clientId: string): string {
  return `device:${clientId}`;
}

export function groupSubject(groupId: string): string {
  return `group:${groupId}`;
}

export function oidcGroupId(providerId: string, groupName: string): string {
  return `oidc:${providerId}:${groupName}`;
}

export function isUserSubject(subject: string): boolean {
  return subject.startsWith("user:") && subject.length > "user:".length;
}

export function isDeviceSubject(subject: string): boolean {
  return subject.startsWith("device:") && subject.length > "device:".length;
}

export function isAnyDeviceSubject(subject: string): boolean {
  return subject === "device" || isDeviceSubject(subject);
}

export function isAnyUserSubject(subject: string): boolean {
  return subject === "user" || isUserSubject(subject);
}

export function isGroupSubject(subject: string): boolean {
  return subject.startsWith("group:") && subject.length > "group:".length;
}

export function validSubject(subject: string): boolean {
  return (
    subject === "anonymous" ||
    subject === "user" ||
    subject === "device" ||
    isUserSubject(subject) ||
    isDeviceSubject(subject) ||
    isGroupSubject(subject)
  );
}

/** Lock subjects additionally include the channel-wide `pass` selector. Passes are not grant subjects. */
export function validLockSubject(subject: string): boolean {
  return subject === "pass" || validSubject(subject);
}

/** Whether a grant stored for `grantScope` applies to `scope`. Family scopes end in ':' and cover their concrete descendants. */
export function grantScopeMatches(grantScope: string, scope: string): boolean {
  if (grantScope === scope) return true;
  return (
    grantScope.endsWith(":") &&
    scope.length > grantScope.length &&
    scope.startsWith(grantScope)
  );
}

/** Find the RoleTierSpec matching a scope (exact match first, then longest prefix ending in ':'). */
export function specForScope(
  policy: AuthPolicy,
  scope: string,
): RoleTierSpec | undefined {
  if (Object.prototype.hasOwnProperty.call(policy.roles, scope)) {
    return policy.roles[scope];
  }
  let best: RoleTierSpec | undefined;
  let bestLen = -1;
  for (const [key, spec] of Object.entries(policy.roles)) {
    if (
      key.endsWith(":") &&
      scope.startsWith(key) &&
      scope.length > key.length
    ) {
      if (key.length > bestLen) {
        best = spec;
        bestLen = key.length;
      }
    }
  }
  return best;
}

export function validRolesForScope(
  policy: AuthPolicy,
  scope: string,
): string[] {
  const spec = specForScope(policy, scope);
  if (!spec) return [];
  return [...new Set([...(spec.ordered ?? []), ...(spec.flat ?? [])])];
}

export function isValidRole(
  policy: AuthPolicy,
  scope: string,
  role: string,
): boolean {
  return validRolesForScope(policy, scope).includes(role);
}

export function isAdminGrant(
  policy: AuthPolicy,
  scope: string,
  role: string,
): boolean {
  return scope === policy.admin.scope && role === policy.admin.role;
}

export function expandScopeRoles(
  policy: AuthPolicy,
  scope: string,
  direct: ReadonlySet<string>,
  isGlobalAdmin: boolean,
): Set<string> {
  const spec = specForScope(policy, scope);
  const effective = new Set<string>();
  if (!spec) return effective;
  const ordered = spec.ordered ?? [];
  const flat = spec.flat ?? [];
  const valid = new Set([...ordered, ...flat]);
  const addRole = (role: string): void => {
    if (!valid.has(role) || effective.has(role)) return;
    effective.add(role);
    const idx = ordered.indexOf(role);
    if (idx >= 0) {
      for (let i = 0; i < idx; i += 1) addRole(ordered[i]!);
    }
    const implied = spec.implies?.[role];
    if (implied) {
      for (const target of implied) addRole(target);
    }
  };
  for (const role of direct) {
    addRole(role);
  }
  if (isGlobalAdmin && spec.adminImplies !== false) {
    for (const r of ordered) effective.add(r);
    for (const r of flat) effective.add(r);
  }
  return effective;
}

export function manageRoleForScope(
  policy: AuthPolicy,
  scope: string,
): string | undefined {
  const spec = specForScope(policy, scope);
  if (!spec) return undefined;
  if (spec.manageRole) return spec.manageRole;
  if (spec.ordered && spec.ordered.length > 0) {
    return spec.ordered[spec.ordered.length - 1];
  }
  if (scope === policy.admin.scope) return policy.admin.role;
  return undefined;
}

export interface TokenStore {
  get(): Promise<string | undefined>;
  set(token: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  #token: string | undefined;

  async get(): Promise<string | undefined> {
    return this.#token;
  }

  async set(token: string): Promise<void> {
    this.#token = token;
  }

  async clear(): Promise<void> {
    this.#token = undefined;
  }
}

export function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(\S.*)$/iu.exec(header.trim());
  return match?.[1]?.trim() || undefined;
}
