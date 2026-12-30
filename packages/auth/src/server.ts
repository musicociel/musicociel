import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import {
  createCookieSigner,
  loadOrCreateCookieSecret,
  type CookieSigner,
} from "./cookies.js";
import {
  createDirFileStore,
  diffEntityChanges,
  formatEntityJson,
  readJsonEntities,
  scopeFileId,
  type AdminFileChange,
  type AdminFileStore,
} from "./store.js";
import {
  DEVICE_COOKIE_NAME,
  PASS_COOKIE_NAME,
  formatAuthCookie,
} from "./auth-cookies.js";
import {
  AUTH_LOCAL_PASSWORD_ROLE,
  AUTH_METHOD_SCOPE,
  AUTH_OIDC_SIGN_IN_ROLE,
  bearerToken,
  deviceCode,
  deviceSubject,
  expandScopeRoles,
  grantScopeMatches,
  groupSubject,
  isAdminGrant,
  isAnyDeviceSubject,
  isAuthMethodScope,
  isDeviceSubject,
  isGroupSubject,
  isElevatedUser,
  isUserSubject,
  isValidRole,
  manageRoleForScope,
  userSubject,
  validRolesForScope,
  validLockSubject,
  validSubject,
  type AccessLock,
  type AccessLockInput,
  type AuthPolicy,
  type DeviceInfo,
  type GrantLevel,
  type GroupInfo,
  type PassGrant,
  type PassInfo,
  type PatScope,
  type Principal,
} from "./index.js";
import { randomSecurityToken } from "./security-tokens.js";
import { paginate, parsePageParams } from "./pagination.js";
import { authMutationRequiresElevation } from "./elevation.js";
import {
  BODY_TOO_LARGE_HEADERS,
  JSON_BODY_LIMIT,
  readJsonBody,
} from "./json-body.js";

export * from "./cookies.js";
export {
  DEVICE_COOKIE_NAME,
  PASS_COOKIE_NAME,
  clearPassCookieHeader,
} from "./auth-cookies.js";
export * from "./account-routes.js";
export * from "./accounts.js";
export * from "./directory.js";
export * from "./elevation.js";
export * from "./json-body.js";
export * from "./merge.js";
export * from "./oidc.js";
export * from "./pagination.js";
export * from "./store.js";

const DEFAULT_PASS_MINUTES = 24 * 60;
const MAX_PASS_MINUTES = 365 * 24 * 60;
const PAIRING_TTL_MINUTES = 10;
const MAX_PAIRING_MINUTES = 90 * 24 * 60;
const PAIRING_STATUS_RETENTION_MS = 60 * 60_000;
const BOOTSTRAP_TTL_MINUTES = 15;
const MAX_PASSES_PER_COOKIE = 8;

export interface GrantRecord {
  id: string;
  subject: string;
  scope: string;
  roles: string[];
  level?: GrantLevel;
  grantedBy: string;
  created: string;
}

export interface LeveledPassGrant extends PassGrant {
  level: GrantLevel;
}

export interface InviteRecord {
  id: string;
  kind: "bootstrap" | "user";
  label: string;
  secret: string;
  grants: PassGrant[];
  groups: string[];
  level?: GrantLevel;
  maxUses?: number;
  uses: number;
  expires?: string;
  disabled: boolean;
  created: string;
  createdBy: string;
}

export interface PassLinkRecord {
  id: string;
  label: string;
  secret: string;
  grants: PassGrant[];
  level?: GrantLevel;
  expires: string;
  disabled: boolean;
  created: string;
  createdBy: string;
}

export interface PairingRecord {
  id: string;
  secret: string;
  label: string;
  reconnectDeviceId?: string;
  redeemedDeviceId?: string;
  grants: PassGrant[];
  groups: string[];
  level?: GrantLevel;
  extra?: unknown;
  expires: string;
  used: boolean;
  created: string;
  createdBy: string;
}

interface DeviceRecord {
  id: string;
  label: string;
  hash?: string;
  created: string;
  lastSeen: string;
}

export type PairingStatus = "pending" | "expired" | "redeemed";

export interface PairingInfo {
  id: string;
  label: string;
  reconnectDeviceId?: string;
  redeemedDeviceId?: string;
  expires: string;
  status: PairingStatus;
  created: string;
}

export interface ListedDevice {
  device: DeviceInfo;
  grants: LeveledPassGrant[];
  groups: string[];
  pairings: PairingInfo[];
}

export interface ListedGroup extends GroupInfo {
  grants: LeveledPassGrant[];
}

export interface ScopeGrantEntry {
  subject: string;
  scope: string;
  roles: string[];
  level: GrantLevel;
  lockedRoles?: string[];
  partiallyLockedRoles?: string[];
  inheritedRoles?: string[];
}

export interface CreateInviteOptions {
  label?: string;
  grants?: PassGrant[];
  groups?: string[];
  level?: GrantLevel;
  expiresInMinutes?: number;
  maxUses?: number;
}

export interface CreatePassOptions {
  label?: string;
  grants: PassGrant[];
  level?: GrantLevel;
  expiresInMinutes?: number;
}

export interface UpdateInviteOptions {
  label?: string;
  level?: GrantLevel;
  disabled?: boolean;
  expires?: string | null;
  maxUses?: number | null;
  grants?: PassGrant[];
  groups?: string[];
}

export interface UpdatePassOptions {
  label?: string;
  level?: GrantLevel;
  disabled?: boolean;
  expires?: string;
  grants?: PassGrant[];
}

export interface CreatePairingOptions {
  label?: string;
  reconnectDeviceId?: string;
  grants?: PassGrant[];
  groups?: string[];
  level?: GrantLevel;
  extra?: unknown;
  expiresInMinutes?: number;
}

export interface InitialGrantInput {
  subject: string;
  scope: string;
  roles: readonly string[];
  level?: GrantLevel;
}

export interface AuthOptions {
  dataDir: string;
  policy: AuthPolicy;
  store?: AdminFileStore;
  cookieSigner?: CookieSigner;
  /** File holding the shared cookie key, instead of a generated one. */
  cookieSecretFile?: string;
  oidcProviders?: readonly string[];
  resolveUser?: (req: IncomingMessage) => Promise<Principal["user"]>;
  isUserActive?: (userId: string) => boolean;
  isUserPrincipalActive?: (principal: Principal) => boolean;
  onAccessChanged?: (subject: string, scope: string) => void | Promise<void>;
  onDeviceChanged?: (device: DeviceInfo) => void | Promise<void>;
  validatePairingExtra?: (extra: unknown) => void | Promise<void>;
  /** Locks written only when initializing a completely empty auth store. */
  initialAccessLocks?: readonly AccessLockInput[];
  /** Grants written only when initializing a completely empty auth store. */
  initialGrants?: readonly InitialGrantInput[];
  onDevicePaired?: (device: DeviceInfo, extra: unknown) => void | Promise<void>;
  isSecureRequest?: (req: IncomingMessage) => boolean;
  now?: () => number;
}

export interface AuthEngine {
  cookieSigner: CookieSigner;
  policy: AuthPolicy;
  principalOf(
    req: IncomingMessage,
    tokenFromQuery?: string,
  ): Promise<Principal>;
  can(principal: Principal, scope: string, role: string): boolean;
  effectiveRoles(principal: Principal, scope: string): Set<string>;
  isAdmin(principal: Principal): boolean;
  isAuthActor(principal: Principal): boolean;
  canManageScope(principal: Principal, scope: string): boolean;
  canManageAnyScope(principal: Principal): boolean;
  hasAnyAdminUser(): boolean;
  ensureBootstrapInvite(): Promise<InviteRecord | undefined>;
  allowsLocalSignupForInvite(secret: string): boolean;
  allowsOidcSignupForInvite(secret: string, providerId: string): boolean;
  seedAdmins(subjects: readonly string[]): Promise<void>;
  grantSystem(subject: string, scope: string, roles: string[]): Promise<void>;
  setSubjectGrant(
    actor: Principal,
    subject: string,
    scope: string,
    roles: string[],
    level?: GrantLevel,
  ): Promise<void>;
  listScopeGrants(actor: Principal, scope: string): ScopeGrantEntry[];
  listSubjectGrants(subject: string): LeveledPassGrant[];
  listAccessLocks(actor: Principal): AccessLock[];
  createAccessLock(
    actor: Principal,
    input: AccessLockInput,
  ): Promise<AccessLock>;
  deleteAccessLock(actor: Principal, id: string): Promise<boolean>;
  lockedDirectorySubjects(actor: Principal, scope: string): string[];
  listSubjectsWithGrants(prefix?: string): string[];
  hasSubjectInAnyGroup(subject: string): boolean;
  removeSubject(actor: Principal, subject: string): Promise<boolean>;
  removeSubjectAsSystem(subject: string): Promise<boolean>;
  removeScope(scope: string): Promise<void>;
  // Groups
  listGroups(actor: Principal): ListedGroup[];
  listGroupsAsSystem(): ListedGroup[];
  createGroup(actor: Principal, name: string): Promise<ListedGroup>;
  updateGroup(
    actor: Principal,
    id: string,
    update: {
      name?: string;
      addMembers?: string[];
      removeMembers?: string[];
    },
  ): Promise<ListedGroup | undefined>;
  deleteGroup(actor: Principal, id: string): Promise<boolean>;
  // User invites
  listInvites(actor: Principal): InviteRecord[];
  createInvite(
    actor: Principal,
    options: CreateInviteOptions,
  ): Promise<InviteRecord>;
  createSystemInvite(options: CreateInviteOptions): Promise<InviteRecord>;
  updateInvite(
    actor: Principal,
    id: string,
    patch: UpdateInviteOptions,
  ): Promise<InviteRecord | undefined>;
  deleteInvite(actor: Principal, id: string): Promise<boolean>;
  previewInvite(
    secret: string,
  ):
    | { ok: true; invite: Omit<InviteRecord, "secret"> }
    | { ok: false; status: number; error: string };
  redeemInvite(
    secret: string,
    principal: Principal,
  ): Promise<
    | {
        ok: true;
        grants: PassGrant[];
        groups: string[];
        kind: "bootstrap" | "user";
      }
    | { ok: false; status: number; error: string }
  >;
  // Pass links
  listPasses(actor: Principal, scope?: string): PassLinkRecord[];
  createPass(
    actor: Principal,
    options: CreatePassOptions,
  ): Promise<PassLinkRecord>;
  updatePass(
    actor: Principal,
    id: string,
    patch: UpdatePassOptions,
  ): Promise<PassLinkRecord | undefined>;
  deletePass(actor: Principal, id: string): Promise<boolean>;
  previewPass(
    secret: string,
  ):
    | { ok: true; pass: Omit<PassLinkRecord, "secret"> }
    | { ok: false; status: number; error: string };
  redeemPass(
    secret: string,
    principal: Principal,
  ): Promise<
    { ok: true; pass: PassInfo } | { ok: false; status: number; error: string }
  >;
  // Paired devices
  listDevices(actor: Principal): ListedDevice[];
  deletePairing(actor: Principal, id: string): Promise<boolean>;
  listDevicesAsSystem(): DeviceInfo[];
  getDevice(id: string): DeviceInfo | undefined;
  createDevice(actor: Principal, label: string): Promise<DeviceInfo>;
  createDeviceAsSystem(
    label: string,
  ): Promise<{ token: string; device: DeviceInfo }>;
  createPairing(
    actor: Principal,
    options: CreatePairingOptions,
  ): Promise<PairingRecord>;
  previewPairing(
    secret: string,
  ):
    | { ok: true; pairing: Omit<PairingRecord, "secret"> }
    | { ok: false; status: number; error: string };
  redeemPairing(
    secret: string,
    principal: Principal,
  ): Promise<
    | { ok: true; token: string; device: DeviceInfo }
    | { ok: false; status: number; error: string }
  >;
  updateDevice(
    actor: Principal,
    id: string,
    patch: { label?: string },
  ): Promise<DeviceInfo | undefined>;
  disconnectDevice(actor: Principal, id: string): Promise<boolean>;
  revokeDevice(actor: Principal, id: string): Promise<boolean>;
  updateDeviceSelf(
    principal: Principal,
    patch: { label?: string },
  ): Promise<DeviceInfo | undefined>;
  revokeDeviceSelf(principal: Principal): Promise<boolean>;
  // HTTP handler & lifecycle
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    principalOverride?: Principal,
  ): Promise<boolean>;
  flush(): Promise<void>;
  reload(): Promise<void>;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomId(): string {
  return randomUUID();
}

function randomSecret(): string {
  return randomSecurityToken();
}

interface BlockedRole {
  scope: string;
  role: string;
}

interface GroupDevice {
  id: string;
  label: string;
}

interface ErrorDetails {
  blockedRoles?: BlockedRole[];
  devices?: GroupDevice[];
}

class HttpError extends Error {
  status: number;

  constructor(
    status: number,
    message: string,
    readonly details?: ErrorDetails,
  ) {
    super(message);
    this.status = status;
  }
}

function httpError(
  status: number,
  message: string,
  details?: ErrorDetails,
): HttpError {
  return new HttpError(status, message, details);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

function isSecureDefault(req: IncomingMessage): boolean {
  const proto = req.headers["x-forwarded-proto"];
  if (typeof proto === "string" && proto.split(",")[0]?.trim() === "https")
    return true;
  return Boolean((req.socket as { encrypted?: boolean }).encrypted);
}

async function readRequestJson(
  req: IncomingMessage,
): Promise<Record<string, unknown> | undefined> {
  const body = await readJsonBody(req, JSON_BODY_LIMIT);
  if (body === "too_large") throw httpError(413, "body_too_large");
  return typeof body === "object" ? body : undefined;
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string | string[]> = {},
): void {
  res
    .writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    })
    .end(JSON.stringify(body));
}

function sanitizeLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().replace(/\s+/gu, " ").slice(0, 80);
  return trimmed || fallback;
}

function bodyGrantLevel(body: Record<string, unknown>): GrantLevel | undefined {
  if (body.level === undefined || body.level === "ordinary") return "ordinary";
  if (body.level === "admin") return "admin";
  return undefined;
}

function patAllows(
  policy: AuthPolicy,
  patScopes: readonly PatScope[],
  scope: string,
  role: string,
): boolean {
  const direct = new Set<string>();
  let patAdmin = false;
  for (const entry of patScopes) {
    if (
      entry.scope === policy.admin.scope &&
      entry.rights.includes(policy.admin.role)
    ) {
      patAdmin = true;
    }
    if (grantScopeMatches(entry.scope, scope)) {
      for (const r of entry.rights) direct.add(r);
    }
  }
  return expandScopeRoles(policy, scope, direct, patAdmin).has(role);
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function withAuthMethodRoles(base: AuthPolicy): AuthPolicy {
  return {
    ...base,
    roles: {
      ...base.roles,
      [AUTH_METHOD_SCOPE]: { flat: [AUTH_LOCAL_PASSWORD_ROLE] },
      "auth:oidc:": { flat: [AUTH_OIDC_SIGN_IN_ROLE] },
    },
  };
}

export async function createAuth(options: AuthOptions): Promise<AuthEngine> {
  const policy = withAuthMethodRoles(options.policy);
  const nowMs = options.now ?? Date.now;
  const isSecure = options.isSecureRequest ?? isSecureDefault;
  const authDir = join(options.dataDir, "auth");
  await mkdir(authDir, { recursive: true, mode: 0o700 });

  const cookieSigner =
    options.cookieSigner ??
    createCookieSigner(
      await loadOrCreateCookieSecret(authDir, options.cookieSecretFile),
    );

  const store = options.store ?? createDirFileStore(authDir);

  interface ScopeGrantsFile {
    scope: string;
    records: GrantRecord[];
  }

  function groupGrantsByScope(list: readonly GrantRecord[]): ScopeGrantsFile[] {
    const byScope = new Map<string, GrantRecord[]>();
    for (const grant of list) {
      const existing = byScope.get(grant.scope);
      if (existing) existing.push(grant);
      else byScope.set(grant.scope, [grant]);
    }
    return [...byScope.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([scope, records]) => ({
        scope,
        records: [...records].sort((a, b) => a.id.localeCompare(b.id)),
      }));
  }

  function serializeDevice(c: DeviceRecord): Omit<DeviceRecord, "lastSeen"> {
    return {
      id: c.id,
      label: c.label,
      ...(c.hash !== undefined ? { hash: c.hash } : {}),
      created: c.created,
    };
  }

  let devices: DeviceRecord[] = [];
  let grants: GrantRecord[] = [];
  let accessLocks: AccessLock[] = [];
  let groups: GroupInfo[] = [];
  let invites: InviteRecord[] = [];
  let passes: PassLinkRecord[] = [];
  let pairings: PairingRecord[] = [];

  let savedDevices = new Map<string, string>();
  let savedGrants = new Map<string, string>();
  let savedLocks = new Map<string, string>();
  let savedGroups = new Map<string, string>();
  let savedInvites = new Map<string, string>();
  let savedPasses = new Map<string, string>();
  let savedPairings = new Map<string, string>();

  const clientLastSeen = new Map<string, string>();

  async function loadFromStore(
    hasUnsavedChanges: () => boolean = () => false,
  ): Promise<boolean> {
    const [
      loadedDevices,
      loadedGrantFiles,
      loadedLocks,
      loadedGroups,
      loadedInvites,
      loadedPasses,
      loadedPairings,
    ] = await Promise.all([
      readJsonEntities<Omit<DeviceRecord, "lastSeen"> & { lastSeen?: string }>(
        store,
        "devices",
      ),
      readJsonEntities<ScopeGrantsFile>(store, "grants"),
      readJsonEntities<AccessLock>(store, "locks"),
      readJsonEntities<GroupInfo>(store, "groups"),
      readJsonEntities<InviteRecord>(store, "invites"),
      readJsonEntities<PassLinkRecord>(store, "passes"),
      readJsonEntities<PairingRecord>(store, "pairings"),
    ]);
    if (hasUnsavedChanges()) return false;
    devices = loadedDevices.map((c) => ({
      ...c,
      lastSeen: clientLastSeen.get(c.id) ?? c.lastSeen ?? c.created,
    }));
    grants = loadedGrantFiles.flatMap((file) =>
      Array.isArray(file.records) ? file.records : [],
    );
    accessLocks = loadedLocks;
    groups = loadedGroups;
    invites = loadedInvites;
    passes = loadedPasses;
    pairings = loadedPairings;

    savedDevices = new Map(
      devices.map((c) => [
        `devices/${c.id}.json`,
        formatEntityJson(serializeDevice(c)),
      ]),
    );
    savedGrants = new Map(
      groupGrantsByScope(grants).map((file) => [
        `grants/${scopeFileId(file.scope)}.json`,
        formatEntityJson(file),
      ]),
    );
    savedLocks = new Map(
      accessLocks.map((lock) => [
        `locks/${lock.id}.json`,
        formatEntityJson(lock),
      ]),
    );
    savedGroups = new Map(
      groups.map((g) => [`groups/${g.id}.json`, formatEntityJson(g)]),
    );
    savedInvites = new Map(
      invites.map((i) => [`invites/${i.id}.json`, formatEntityJson(i)]),
    );
    savedPasses = new Map(
      loadedPasses.map((p) => [`passes/${p.id}.json`, formatEntityJson(p)]),
    );
    savedPairings = new Map(
      pairings.map((p) => [`pairings/${p.id}.json`, formatEntityJson(p)]),
    );
    return true;
  }

  await loadFromStore();
  function deviceBlockedRoles(
    roleGrants: readonly Pick<PassGrant, "scope" | "roles">[],
  ): BlockedRole[] {
    return roleGrants.flatMap((grant) =>
      grant.roles
        .filter(
          (role) =>
            isAdminGrant(policy, grant.scope, role) ||
            isAuthMethodScope(grant.scope),
        )
        .map((role) => ({ scope: grant.scope, role })),
    );
  }

  function groupDevices(group: GroupInfo): GroupDevice[] {
    return group.members.filter(isDeviceSubject).map((subject) => {
      const id = subject.slice("device:".length);
      return {
        id,
        label: devices.find((device) => device.id === id)?.label ?? id,
      };
    });
  }

  function groupGrants(groupId: string): GrantRecord[] {
    return grants.filter((grant) => grant.subject === groupSubject(groupId));
  }

  for (const group of groups) {
    const devices = groupDevices(group);
    if (devices.length === 0) continue;
    const blockedRoles = deviceBlockedRoles(groupGrants(group.id));
    if (blockedRoles.length === 0) continue;
    console.warn(
      `[musicociel/auth] Group "${group.name}" (${group.id}) contains devices ${devices.map((device) => device.label).join(", ")} with device-incompatible rights ${blockedRoles.map(({ scope, role }) => `${scope}/${role}`).join(", ")}; those rights are ignored for devices.`,
    );
  }

  let saveQueue: Promise<void> = Promise.resolve();

  if (
    (options.initialAccessLocks?.length || options.initialGrants?.length) &&
    devices.length === 0 &&
    grants.length === 0 &&
    accessLocks.length === 0 &&
    groups.length === 0 &&
    invites.length === 0 &&
    passes.length === 0 &&
    pairings.length === 0
  ) {
    accessLocks = (options.initialAccessLocks ?? []).map((input) =>
      buildAccessLock(input, "system", initialAccessLockId(input)),
    );
    grants = buildInitialGrants(options.initialGrants ?? []);
    if (accessLocks.length > 0 || grants.length > 0) await save();
  }

  function isExpired(iso: string | undefined): boolean {
    return iso !== undefined && Date.parse(iso) <= nowMs();
  }

  function activePassesFor(principal: Principal): PassLinkRecord[] {
    return (principal.passes ?? []).flatMap((pass) => {
      const live = passes.find((link) => link.id === pass.linkId);
      return live && !live.disabled && !isExpired(live.expires) ? [live] : [];
    });
  }

  function isActiveForDynamicCan(principal: Principal): boolean {
    if (principal.user && !isUserPrincipalActive(principal)) return false;
    if (principal.device && !activeDeviceFor(principal)) return false;
    return !principal.passes?.length || activePassesFor(principal).length > 0;
  }

  function publicDevice(c: DeviceRecord): DeviceInfo {
    return {
      id: c.id,
      code: deviceCode(c.id),
      label: c.label,
      created: c.created,
      lastSeen: clientLastSeen.get(c.id) ?? c.lastSeen ?? c.created,
      paired: c.hash !== undefined,
    };
  }

  function pendingChanges(): {
    changes: AdminFileChange[];
    markSaved: () => void;
  } {
    const now = nowMs();
    pairings = pairings
      .filter(
        (pairing) =>
          Date.parse(pairing.expires) + PAIRING_STATUS_RETENTION_MS > now,
      )
      .map((pairing) =>
        pairing.used || isExpired(pairing.expires)
          ? { ...pairing, secret: "", grants: [], groups: [] }
          : pairing,
      );
    const deviceDiff = diffEntityChanges(
      "devices",
      savedDevices,
      devices,
      (c) => c.id,
      serializeDevice,
    );
    const grantDiff = diffEntityChanges(
      "grants",
      savedGrants,
      groupGrantsByScope(grants),
      (file) => scopeFileId(file.scope),
    );
    const lockDiff = diffEntityChanges(
      "locks",
      savedLocks,
      accessLocks,
      (lock) => lock.id,
    );
    const groupDiff = diffEntityChanges(
      "groups",
      savedGroups,
      groups,
      (g) => g.id,
    );
    const inviteDiff = diffEntityChanges(
      "invites",
      savedInvites,
      invites,
      (i) => i.id,
    );
    const passDiff = diffEntityChanges(
      "passes",
      savedPasses,
      passes,
      (p) => p.id,
    );
    const pairingDiff = diffEntityChanges(
      "pairings",
      savedPairings,
      pairings,
      (p) => p.id,
    );
    const changes = [
      ...deviceDiff.changes,
      ...grantDiff.changes,
      ...lockDiff.changes,
      ...groupDiff.changes,
      ...inviteDiff.changes,
      ...passDiff.changes,
      ...pairingDiff.changes,
    ];
    return {
      changes,
      markSaved() {
        savedDevices = deviceDiff.nextMap;
        savedGrants = grantDiff.nextMap;
        savedLocks = lockDiff.nextMap;
        savedGroups = groupDiff.nextMap;
        savedInvites = inviteDiff.nextMap;
        savedPasses = passDiff.nextMap;
        savedPairings = pairingDiff.nextMap;
      },
    };
  }

  async function writePendingChanges(): Promise<void> {
    const { changes, markSaved } = pendingChanges();
    if (!changes.length) return;
    await store.commit(changes, "Update auth state");
    markSaved();
  }

  function enqueue(action: () => Promise<void>): Promise<void> {
    saveQueue = saveQueue.catch(() => undefined).then(action);
    return saveQueue;
  }

  function save(): Promise<void> {
    return enqueue(writePendingChanges);
  }

  async function reload(): Promise<void> {
    await enqueue(async () => {
      do await writePendingChanges();
      while (!(await loadFromStore(() => pendingChanges().changes.length > 0)));
    });
    await notify("*", "*");
  }

  async function notify(subject: string, scope: string): Promise<void> {
    await options.onAccessChanged?.(subject, scope);
  }

  async function notifyGroupMembers(
    groupId: string,
    scopes: Iterable<string>,
  ): Promise<void> {
    const group = groups.find((g) => g.id === groupId);
    if (!group) return;
    for (const member of group.members) {
      for (const scope of scopes) await notify(member, scope);
    }
  }

  function isUserPrincipalActive(principal: Principal): boolean {
    if (!principal.user) return false;
    if (options.isUserPrincipalActive) {
      return options.isUserPrincipalActive(principal);
    }
    if (options.isUserActive) return options.isUserActive(principal.user.id);
    return true;
  }

  function activeDeviceFor(principal: Principal): DeviceRecord | undefined {
    const id = principal.device?.id;
    if (!id) return undefined;
    const record = devices.find((c) => c.id === id);
    if (!record) return undefined;
    if (
      principal.deviceTokenHash !== undefined &&
      record.hash !== principal.deviceTokenHash
    ) {
      return undefined;
    }
    return record;
  }

  type AccessChannel = "user" | "device" | "pass" | "public";

  function grantLevel(grant: Pick<GrantRecord, "level">): GrantLevel {
    return grant.level ?? "ordinary";
  }

  function inputGrantLevel(level: GrantLevel | undefined): GrantLevel {
    return level === "admin" ? "admin" : "ordinary";
  }

  function lockScopeMatches(
    lockScope: string | undefined,
    scope: string,
  ): boolean {
    if (!lockScope) return true;
    if (lockScope.endsWith(":")) return scope.startsWith(lockScope);
    return lockScope === scope;
  }

  function roleContributesToLockedRole(
    scope: string,
    directRole: string,
    lockedRole: string | undefined,
  ): boolean {
    if (!lockedRole) return true;
    if (!isValidRole(policy, scope, directRole)) return false;
    return expandScopeRoles(policy, scope, new Set([directRole]), false).has(
      lockedRole,
    );
  }

  function lockSubjectMatches(
    lockSubject: string | undefined,
    principal: Principal,
    channel: AccessChannel,
  ): boolean {
    if (!lockSubject) return true;
    if (lockSubject === "anonymous") return channel === "public";
    if (lockSubject === "user") return channel === "user";
    if (lockSubject === "device") return channel === "device";
    if (lockSubject === "pass") return channel === "pass";
    if (lockSubject.startsWith("user:")) {
      return (
        channel === "user" &&
        lockSubject === userSubject(principal.user?.id ?? "")
      );
    }
    if (lockSubject.startsWith("device:")) {
      const device =
        channel === "device" ? activeDeviceFor(principal) : undefined;
      return device !== undefined && lockSubject === deviceSubject(device.id);
    }
    if (lockSubject.startsWith("group:")) {
      const subjects =
        channel === "user"
          ? userSubjectsOf(principal)
          : channel === "device"
            ? deviceSubjectsOf(principal)
            : [];
      return subjects.includes(lockSubject);
    }
    return false;
  }

  function ordinaryRoleLocked(
    principal: Principal,
    channel: AccessChannel,
    scope: string,
    directRole: string,
  ): boolean {
    return accessLocks.some(
      (lock) =>
        lockScopeMatches(lock.scope, scope) &&
        roleContributesToLockedRole(scope, directRole, lock.role) &&
        lockSubjectMatches(lock.subject, principal, channel),
    );
  }

  function channelDirectRolesFrom(
    records: readonly GrantRecord[],
    principal: Principal,
    channel: AccessChannel,
    subjects: readonly string[],
    scope: string,
  ): Set<string> {
    const result = new Set<string>();
    const subjectSet = new Set(subjects);
    for (const grant of records) {
      if (
        !grantScopeMatches(grant.scope, scope) ||
        !subjectSet.has(grant.subject)
      ) {
        continue;
      }
      if (grantLevel(grant) === "admin") {
        for (const role of grant.roles) result.add(role);
        continue;
      }
      for (const role of grant.roles) {
        if (!ordinaryRoleLocked(principal, channel, scope, role))
          result.add(role);
      }
    }
    return result;
  }

  function channelDirectRoles(
    principal: Principal,
    channel: AccessChannel,
    subjects: readonly string[],
    scope: string,
  ): Set<string> {
    return channelDirectRolesFrom(grants, principal, channel, subjects, scope);
  }

  function addGroupClosure(
    result: Set<string>,
    seedGroupIds: Iterable<string>,
  ) {
    const seen = new Set<string>();
    const visit = (groupId: string) => {
      if (seen.has(groupId)) return;
      seen.add(groupId);
      const group = groups.find((entry) => entry.id === groupId);
      if (!group) return;
      result.add(groupSubject(group.id));
      for (const member of group.members) {
        if (isGroupSubject(member)) visit(member.slice("group:".length));
      }
    };
    for (const groupId of seedGroupIds) visit(groupId);
  }

  function userSubjectsOf(
    principal: Principal,
    includeInactiveUser = false,
  ): string[] {
    if (
      !principal.user ||
      (!includeInactiveUser && !isUserPrincipalActive(principal))
    )
      return [];
    const sub = userSubject(principal.user.id);
    const result = new Set<string>([sub, "user"]);
    const externalLower = new Set(
      principal.user.groups.map((g) => g.toLowerCase()),
    );
    for (const g of principal.user.groups) result.add(groupSubject(g));
    addGroupClosure(
      result,
      groups
        .filter(
          (group) =>
            group.members.includes(sub) ||
            externalLower.has(group.name.toLowerCase()) ||
            externalLower.has(group.id.toLowerCase()),
        )
        .map((group) => group.id),
    );
    return [...result];
  }

  function deviceSubjectsOf(principal: Principal): string[] {
    const device = activeDeviceFor(principal);
    if (!device) return [];
    const sub = deviceSubject(device.id);
    const result = new Set<string>([sub, "device"]);
    addGroupClosure(
      result,
      groups
        .filter((group) => group.members.includes(sub))
        .map((group) => group.id),
    );
    return [...result];
  }

  function isUserGlobalAdmin(principal: Principal): boolean {
    const uSubs = userSubjectsOf(principal);
    if (uSubs.length === 0) return false;
    return channelDirectRoles(principal, "user", uSubs, policy.admin.scope).has(
      policy.admin.role,
    );
  }

  function baseCan(principal: Principal, scope: string, role: string): boolean {
    if (!isValidRole(policy, scope, role)) return false;

    // 1. User subjects (only Users can be global admin)
    const uSubs = userSubjectsOf(principal);
    if (uSubs.length > 0) {
      const globalAdmin = channelDirectRoles(
        principal,
        "user",
        uSubs,
        policy.admin.scope,
      ).has(policy.admin.role);
      const uDirect = channelDirectRoles(principal, "user", uSubs, scope);
      if (expandScopeRoles(policy, scope, uDirect, globalAdmin).has(role)) {
        return true;
      }
    }

    // 2. Paired Device subjects (never global admin or authentication-method subjects)
    if (!isAuthMethodScope(scope) && !isAdminGrant(policy, scope, role)) {
      const cSubs = deviceSubjectsOf(principal);
      if (cSubs.length > 0) {
        const cDirect = channelDirectRoles(principal, "device", cSubs, scope);
        if (expandScopeRoles(policy, scope, cDirect, false).has(role)) {
          return true;
        }
      }
    }

    // 3. Ephemeral Passes (O(1) lookup against live PassLinkRecords; never admin or authentication-method subjects)
    if (
      principal.passes?.length &&
      !isAuthMethodScope(scope) &&
      !isAdminGrant(policy, scope, role)
    ) {
      const passDirect = new Set<string>();
      for (const live of activePassesFor(principal)) {
        for (const g of live.grants) {
          if (!grantScopeMatches(g.scope, scope)) continue;
          for (const r of g.roles) {
            if (
              (live.level ?? "ordinary") === "admin" ||
              !ordinaryRoleLocked(principal, "pass", scope, r)
            ) {
              passDirect.add(r);
            }
          }
        }
      }
      if (expandScopeRoles(policy, scope, passDirect, false).has(role)) {
        return true;
      }
    }

    // 4. Anonymous grants
    const anonDirect = channelDirectRoles(
      principal,
      "public",
      ["anonymous"],
      scope,
    );
    if (expandScopeRoles(policy, scope, anonDirect, false).has(role)) {
      return true;
    }

    return false;
  }

  function can(principal: Principal, scope: string, role: string): boolean {
    if (!isValidRole(policy, scope, role)) return false;
    if (isPat(principal) && !policy.patAllowed(scope, role)) return false;
    if (principal.patScopes && principal.patScopes.length > 0) {
      if (!patAllows(policy, principal.patScopes, scope, role)) return false;
    }
    if (baseCan(principal, scope, role)) return true;
    if (policy.dynamicCan && isActiveForDynamicCan(principal)) {
      return policy.dynamicCan(principal, scope, role, baseCan, can);
    }
    return false;
  }

  function effectiveRoles(principal: Principal, scope: string): Set<string> {
    const out = new Set<string>();
    for (const r of validRolesForScope(policy, scope)) {
      if (can(principal, scope, r)) out.add(r);
    }
    return out;
  }

  function isPat(principal: Principal): boolean {
    return principal.patId !== undefined || principal.patScopes !== undefined;
  }

  function isAuthActor(principal: Principal): boolean {
    return !isPat(principal);
  }

  function isAdmin(principal: Principal): boolean {
    return isUserGlobalAdmin(principal);
  }

  function isAuthAdmin(principal: Principal): boolean {
    return !isPat(principal) && isUserGlobalAdmin(principal);
  }

  function canManageScope(principal: Principal, scope: string): boolean {
    if (isPat(principal)) return false;
    if (isUserGlobalAdmin(principal)) return true;
    const role = manageRoleForScope(policy, scope);
    if (!role) return false;
    return can(principal, scope, role);
  }

  function canManageAnyScope(principal: Principal): boolean {
    if (isPat(principal)) return false;
    if (isUserGlobalAdmin(principal)) return true;
    return grants.some((grant) => canManageScope(principal, grant.scope));
  }

  function actorIdOf(principal: Principal): string {
    if (principal.user) return userSubject(principal.user.id);
    if (principal.device) return deviceSubject(principal.device.id);
    return "system";
  }

  function hasAnyAdminUserIn(
    candidateGrants: readonly GrantRecord[],
    candidateGroups: readonly GroupInfo[],
  ): boolean {
    for (const grant of candidateGrants) {
      if (
        grant.scope !== policy.admin.scope ||
        !grant.roles.includes(policy.admin.role) ||
        grantLevel(grant) !== "admin"
      ) {
        continue;
      }
      const sub = grant.subject;
      if (isUserSubject(sub)) {
        const uid = sub.slice("user:".length);
        if (!options.isUserActive || options.isUserActive(uid)) return true;
      } else if (isGroupSubject(sub)) {
        const gid = sub.slice("group:".length);
        const appGroup = candidateGroups.find((g) => g.id === gid);
        if (!appGroup) {
          // External OIDC group admin seed
          return true;
        }
        for (const member of appGroup.members) {
          if (isUserSubject(member)) {
            const uid = member.slice("user:".length);
            if (!options.isUserActive || options.isUserActive(uid)) return true;
          }
        }
      }
    }
    return false;
  }

  function hasAnyAdminUser(): boolean {
    return hasAnyAdminUserIn(grants, groups);
  }

  function cleanGrantsInput(
    rawGrants: readonly PassGrant[] | undefined,
  ): PassGrant[] {
    if (!rawGrants) return [];
    const byScope = new Map<string, Set<string>>();
    for (const item of rawGrants) {
      if (!item || typeof item.scope !== "string" || !Array.isArray(item.roles))
        continue;
      const scope = item.scope.trim();
      if (!scope) continue;
      for (const r of item.roles) {
        if (typeof r !== "string" || !isValidRole(policy, scope, r)) {
          throw httpError(400, "invalid_role");
        }
        let set = byScope.get(scope);
        if (!set) {
          set = new Set();
          byScope.set(scope, set);
        }
        set.add(r);
      }
    }
    return [...byScope.entries()].map(([scope, roles]) => ({
      scope,
      roles: [...roles],
    }));
  }

  function validateDeviceGrants(targetGrants: readonly PassGrant[]): void {
    const blockedRoles = deviceBlockedRoles(targetGrants);
    if (blockedRoles.length > 0) {
      throw httpError(400, "role_not_allowed_for_device", { blockedRoles });
    }
  }

  function validateGroupForDevice(groupId: string): void {
    const blockedRoles = deviceBlockedRoles(groupGrants(groupId));
    if (blockedRoles.length > 0) {
      throw httpError(400, "group_not_allowed_for_device", { blockedRoles });
    }
  }

  async function principalOf(
    req: IncomingMessage,
    tokenFromQuery?: string,
  ): Promise<Principal> {
    const cookies = parseCookies(req.headers.cookie);

    // 1. User (session cookie or PAT)
    const user = options.resolveUser
      ? await options.resolveUser(req).catch(() => undefined)
      : undefined;

    // 2. Paired Device (Bearer token, query token, or signed cookie)
    let clientToken: string | undefined;
    const headerToken = bearerToken(req.headers.authorization);
    if (headerToken && !headerToken.startsWith("mcpat_")) {
      clientToken = headerToken;
    } else if (tokenFromQuery && !tokenFromQuery.startsWith("mcpat_")) {
      clientToken = tokenFromQuery;
    } else if (cookies[DEVICE_COOKIE_NAME]) {
      const verified = cookieSigner.verify(
        DEVICE_COOKIE_NAME,
        cookies[DEVICE_COOKIE_NAME],
      );
      if (verified) clientToken = verified;
    }

    let device: DeviceInfo | undefined;
    let deviceTokenHash: string | undefined;
    if (clientToken) {
      const h = sha256(clientToken);
      const record = devices.find((c) => c.hash === h);
      if (record) {
        clientLastSeen.set(record.id, new Date(nowMs()).toISOString());
        device = publicDevice(record);
        deviceTokenHash = record.hash;
      }
    }

    // 3. Ephemeral Passes (signed cookie containing active pass link IDs)
    let activePasses: PassInfo[] | undefined;
    if (cookies[PASS_COOKIE_NAME]) {
      const ids = cookieSigner.verifyJson<string[]>(
        PASS_COOKIE_NAME,
        cookies[PASS_COOKIE_NAME],
      );
      if (Array.isArray(ids)) {
        const resolved: PassInfo[] = [];
        for (const linkId of ids) {
          if (typeof linkId !== "string") continue;
          const live = passes.find((p) => p.id === linkId);
          if (!live || live.disabled || isExpired(live.expires)) continue;
          resolved.push({
            linkId: live.id,
            label: live.label,
            grants: live.grants.map((g) => ({
              scope: g.scope,
              roles: [...g.roles],
            })),
            expires: live.expires,
          });
        }
        if (resolved.length > 0) activePasses = resolved;
      }
    }

    return {
      ...(user ? { user } : {}),
      ...(device ? { device } : {}),
      ...(deviceTokenHash ? { deviceTokenHash } : {}),
      ...(activePasses ? { passes: activePasses } : {}),
    };
  }

  async function ensureBootstrapInvite(): Promise<InviteRecord | undefined> {
    if (hasAnyAdminUser()) return undefined;
    const existing = invites.find(
      (i) =>
        i.kind === "bootstrap" &&
        !i.disabled &&
        !isExpired(i.expires) &&
        (i.maxUses === undefined || i.uses < i.maxUses),
    );
    if (existing) return existing;
    const invite: InviteRecord = {
      id: randomId(),
      kind: "bootstrap",
      label: "Bootstrap admin",
      secret: randomSecret(),
      grants: [{ scope: policy.admin.scope, roles: [policy.admin.role] }],
      groups: [],
      level: "admin",
      maxUses: 1,
      uses: 0,
      expires: new Date(nowMs() + BOOTSTRAP_TTL_MINUTES * 60_000).toISOString(),
      disabled: false,
      created: new Date(nowMs()).toISOString(),
      createdBy: "system",
    };
    invites = [...invites, invite];
    await save();
    return invite;
  }

  function disableUsedBootstrapInvite(invite: InviteRecord): void {
    if (invite.disabled) return;
    invites = invites.map((candidate) =>
      candidate.id === invite.id ? { ...candidate, disabled: true } : candidate,
    );
    void save().catch(() => undefined);
  }

  function bootstrapInviteUsed(invite: InviteRecord): boolean {
    if (invite.kind !== "bootstrap" || !hasAnyAdminUser()) return false;
    disableUsedBootstrapInvite(invite);
    return true;
  }

  function inviteUserCan(
    invite: InviteRecord,
    scope: string,
    role: string,
  ): boolean {
    const user: NonNullable<Principal["user"]> = {
      id: "invite-prospect",
      name: "Invite prospect",
      identities: [],
      groups: [...invite.groups],
    };
    const principal: Principal = { user };
    const level = inputGrantLevel(invite.level);
    const prospective: GrantRecord[] = [
      ...grants,
      ...invite.grants.map((grant, index) => ({
        id: `invite-prospect-${index}`,
        subject: userSubject(user.id),
        scope: grant.scope,
        roles: [...grant.roles],
        level,
        grantedBy: invite.createdBy,
        created: invite.created,
      })),
    ];
    const subjects = userSubjectsOf(principal, true);
    const globalAdmin = channelDirectRolesFrom(
      prospective,
      principal,
      "user",
      subjects,
      policy.admin.scope,
    ).has(policy.admin.role);
    const direct = channelDirectRolesFrom(
      prospective,
      principal,
      "user",
      subjects,
      scope,
    );
    return expandScopeRoles(policy, scope, direct, globalAdmin).has(role);
  }

  function usableInvite(secret: string): InviteRecord | undefined {
    const invite = invites.find((i) => i.secret === secret);
    if (!invite || bootstrapInviteUsed(invite)) return undefined;
    if (invite.disabled || isExpired(invite.expires)) return undefined;
    if (invite.maxUses !== undefined && invite.uses >= invite.maxUses) {
      return undefined;
    }
    return invite;
  }

  function allowsLocalSignupForInvite(secret: string): boolean {
    const invite = usableInvite(secret);
    return invite
      ? inviteUserCan(invite, AUTH_METHOD_SCOPE, AUTH_LOCAL_PASSWORD_ROLE)
      : false;
  }

  function allowsOidcSignupForInvite(
    secret: string,
    providerId: string,
  ): boolean {
    const invite = usableInvite(secret);
    return invite
      ? inviteUserCan(invite, `auth:oidc:${providerId}`, AUTH_OIDC_SIGN_IN_ROLE)
      : false;
  }

  function validAuthMethodSubject(subject: string): boolean {
    return (
      subject === "anonymous" ||
      subject === "user" ||
      isUserSubject(subject) ||
      isGroupSubject(subject)
    );
  }

  async function grantSystem(
    subject: string,
    scope: string,
    roles: string[],
  ): Promise<void> {
    if (!validSubject(subject)) throw httpError(400, "invalid_subject");
    if (isAuthMethodScope(scope) && !validAuthMethodSubject(subject)) {
      throw httpError(400, "invalid_subject");
    }
    const valid = roles.filter((r) => isValidRole(policy, scope, r));
    if (valid.length === 0) return;
    if (isAnyDeviceSubject(subject)) {
      validateDeviceGrants([{ scope, roles: valid }]);
    }
    const existing = grants.find(
      (g) =>
        g.subject === subject && g.scope === scope && grantLevel(g) === "admin",
    );
    const merged = [...new Set([...(existing?.roles ?? []), ...valid])];
    grants = [
      ...grants.filter(
        (g) =>
          !(
            g.subject === subject &&
            g.scope === scope &&
            grantLevel(g) === "admin"
          ),
      ),
      {
        id: existing?.id ?? randomId(),
        subject,
        scope,
        roles: merged,
        level: "admin",
        grantedBy: "system",
        created: existing?.created ?? new Date(nowMs()).toISOString(),
      },
    ];
    await save();
    if (isGroupSubject(subject)) {
      await notifyGroupMembers(subject.slice("group:".length), [scope]);
    } else {
      await notify(subject, scope);
    }
  }

  async function seedAdmins(subjects: readonly string[]): Promise<void> {
    for (const sub of subjects) {
      if (!isUserSubject(sub) && !isGroupSubject(sub)) continue;
      await grantSystem(sub, policy.admin.scope, [policy.admin.role]);
    }
  }

  async function setSubjectGrant(
    actor: Principal,
    subject: string,
    scope: string,
    rawRoles: string[],
    level: GrantLevel = "ordinary",
  ): Promise<void> {
    if (!validSubject(subject)) throw httpError(400, "invalid_subject");
    if (isAuthMethodScope(scope) && !validAuthMethodSubject(subject)) {
      throw httpError(400, "invalid_subject");
    }
    if (!canManageScope(actor, scope)) throw httpError(403, "forbidden");
    if (level === "admin" && !isAuthAdmin(actor)) {
      throw httpError(403, "forbidden");
    }
    const roles = [...new Set(rawRoles)];
    for (const r of roles) {
      if (!isValidRole(policy, scope, r)) throw httpError(400, "invalid_role");
      if (isAdminGrant(policy, scope, r) && !isAuthAdmin(actor)) {
        throw httpError(403, "forbidden");
      }
      if (
        policy.canAssignSubject &&
        !policy.canAssignSubject(actor, subject, scope, r, can)
      ) {
        throw httpError(403, "forbidden");
      }
    }
    if (isAnyDeviceSubject(subject)) {
      validateDeviceGrants([{ scope, roles }]);
    }
    if (isGroupSubject(subject)) {
      const gid = subject.slice("group:".length);
      const group = groups.find((g) => g.id === gid);
      const devices = group ? groupDevices(group) : [];
      const blockedRoles = deviceBlockedRoles([{ scope, roles }]);
      if (devices.length > 0 && blockedRoles.length > 0) {
        throw httpError(400, "group_has_devices", { blockedRoles, devices });
      }
    }

    const nextGrants = grants.filter(
      (g) =>
        !(
          g.subject === subject &&
          g.scope === scope &&
          grantLevel(g) === level
        ),
    );
    if (roles.length > 0) {
      nextGrants.push({
        id: randomId(),
        subject,
        scope,
        roles,
        level,
        grantedBy: actorIdOf(actor),
        created: new Date(nowMs()).toISOString(),
      });
    }

    if (hasAnyAdminUser() && !hasAnyAdminUserIn(nextGrants, groups)) {
      throw httpError(409, "last_admin");
    }

    const prev = grants;
    grants = nextGrants;
    try {
      await save();
    } catch (error) {
      grants = prev;
      throw error;
    }
    if (isGroupSubject(subject)) {
      await notifyGroupMembers(subject.slice("group:".length), [scope]);
    } else {
      await notify(subject, scope);
    }
  }

  function fakeUserPrincipal(id: string): Principal {
    return {
      user: {
        id,
        name: id,
        identities: [],
        groups: [],
      },
    };
  }

  function fakeDevicePrincipal(id: string): Principal {
    const record = devices.find((device) => device.id === id);
    return {
      device: {
        id,
        code: record ? deviceCode(id) : "",
        label: record?.label ?? id,
        created: record?.created ?? "",
        lastSeen: record?.lastSeen ?? "",
        paired: record?.hash !== undefined,
      },
    };
  }

  function memberCases(
    groupId: string,
    seen = new Set<string>(),
  ): Array<{ principal: Principal; channel: AccessChannel }> {
    if (seen.has(groupId)) return [];
    seen.add(groupId);
    const group = groups.find((entry) => entry.id === groupId);
    if (!group) return [];
    return group.members.flatMap((member) => {
      if (isUserSubject(member)) {
        return [
          {
            principal: fakeUserPrincipal(member.slice("user:".length)),
            channel: "user" as const,
          },
        ];
      }
      if (isDeviceSubject(member)) {
        return [
          {
            principal: fakeDevicePrincipal(member.slice("device:".length)),
            channel: "device" as const,
          },
        ];
      }
      if (isGroupSubject(member)) {
        return memberCases(member.slice("group:".length), seen);
      }
      return [];
    });
  }

  function roleLockImpact(
    grant: GrantRecord,
    role: string,
    evaluationScope = grant.scope,
  ): "active" | "inactive" | "partially-inactive" {
    if (grantLevel(grant) === "admin") return "active";
    let cases: Array<{ principal: Principal; channel: AccessChannel }>;
    if (grant.subject === "anonymous") {
      cases = [{ principal: {}, channel: "public" }];
    } else if (isUserSubject(grant.subject)) {
      cases = [
        {
          principal: fakeUserPrincipal(grant.subject.slice("user:".length)),
          channel: "user",
        },
      ];
    } else if (isDeviceSubject(grant.subject)) {
      cases = [
        {
          principal: fakeDevicePrincipal(grant.subject.slice("device:".length)),
          channel: "device",
        },
      ];
    } else if (isGroupSubject(grant.subject)) {
      cases = memberCases(grant.subject.slice("group:".length));
    } else if (grant.subject === "user" || grant.subject === "device") {
      const matching = accessLocks.filter(
        (lock) =>
          lockScopeMatches(lock.scope, evaluationScope) &&
          roleContributesToLockedRole(evaluationScope, role, lock.role),
      );
      if (
        matching.some((lock) => !lock.subject || lock.subject === grant.subject)
      ) {
        return "inactive";
      }
      if (
        matching.some((lock) =>
          grant.subject === "user"
            ? lock.subject?.startsWith("user:") ||
              lock.subject?.startsWith("group:")
            : lock.subject?.startsWith("device:") ||
              lock.subject?.startsWith("group:"),
        )
      ) {
        return "partially-inactive";
      }
      return "active";
    } else {
      cases = [];
    }
    if (cases.length === 0) return "active";
    const blocked = cases.filter(({ principal, channel }) =>
      ordinaryRoleLocked(principal, channel, evaluationScope, role),
    ).length;
    if (blocked === cases.length) return "inactive";
    if (blocked > 0) return "partially-inactive";
    return "active";
  }

  function inheritedGrantRoles(
    grant: GrantRecord,
    evaluationScope = grant.scope,
  ): string[] {
    let principal: Principal | undefined;
    if (grant.subject === "anonymous") principal = {};
    else if (isUserSubject(grant.subject)) {
      principal = fakeUserPrincipal(grant.subject.slice("user:".length));
    } else if (isDeviceSubject(grant.subject)) {
      principal = fakeDevicePrincipal(grant.subject.slice("device:".length));
    }
    if (!principal) return [];
    const directExpanded = expandScopeRoles(
      policy,
      grant.scope,
      new Set(grant.roles),
      false,
    );
    return [...effectiveRoles(principal, evaluationScope)].filter(
      (role) => !directExpanded.has(role),
    );
  }

  function listScopeGrants(actor: Principal, scope: string): ScopeGrantEntry[] {
    if (!canManageScope(actor, scope)) throw httpError(403, "forbidden");
    return grants
      .filter(
        (g) =>
          g.roles.length > 0 &&
          (g.scope === scope ||
            (!scope.endsWith(":") && grantScopeMatches(g.scope, scope))),
      )
      .map((g) => {
        const lockedRoles =
          grantLevel(g) === "ordinary"
            ? g.roles.filter(
                (role) => roleLockImpact(g, role, scope) === "inactive",
              )
            : [];
        const partiallyLockedRoles =
          grantLevel(g) === "ordinary"
            ? g.roles.filter(
                (role) =>
                  roleLockImpact(g, role, scope) === "partially-inactive",
              )
            : [];
        const inheritedRoles = inheritedGrantRoles(g, scope);
        return {
          subject: g.subject,
          scope: g.scope,
          roles: [...g.roles],
          level: grantLevel(g),
          ...(lockedRoles.length ? { lockedRoles } : {}),
          ...(partiallyLockedRoles.length ? { partiallyLockedRoles } : {}),
          ...(inheritedRoles.length ? { inheritedRoles } : {}),
        };
      });
  }

  function listSubjectGrants(subject: string): LeveledPassGrant[] {
    return grants
      .filter((g) => g.subject === subject && g.roles.length > 0)
      .map((g) => ({
        scope: g.scope,
        roles: [...g.roles],
        level: grantLevel(g),
      }));
  }

  function lockedDirectorySubjects(actor: Principal, scope: string): string[] {
    if (!isAuthActor(actor)) return ["*"];
    if (isAuthAdmin(actor)) return [];
    const expandLockedSubject = (
      subject: string,
      result: Set<string>,
      seen = new Set<string>(),
    ): void => {
      result.add(subject);
      if (!isGroupSubject(subject) || seen.has(subject)) return;
      seen.add(subject);
      const group = groups.find(
        (entry) => entry.id === subject.slice("group:".length),
      );
      for (const member of group?.members ?? []) {
        expandLockedSubject(member, result, seen);
      }
    };
    const validRoles = validRolesForScope(policy, scope);
    if (validRoles.length === 0) return [];
    const lockedRolesBySubject = new Map<string, Set<string>>();
    for (const lock of accessLocks.filter((entry) =>
      lockScopeMatches(entry.scope, scope),
    )) {
      const lockedRoles = validRoles.filter((role) =>
        roleContributesToLockedRole(scope, role, lock.role),
      );
      if (lockedRoles.length === 0) continue;
      const subjects = new Set<string>();
      if (lock.subject) expandLockedSubject(lock.subject, subjects);
      else subjects.add("*");
      for (const subject of subjects) {
        const locked = lockedRolesBySubject.get(subject) ?? new Set<string>();
        for (const role of lockedRoles) locked.add(role);
        lockedRolesBySubject.set(subject, locked);
      }
    }
    return [...lockedRolesBySubject]
      .filter(([, lockedRoles]) => lockedRoles.size === validRoles.length)
      .map(([subject]) => subject);
  }

  function listSubjectsWithGrants(prefix?: string): string[] {
    const subs = new Set<string>();
    for (const g of grants) {
      if (!prefix || g.subject.startsWith(prefix)) subs.add(g.subject);
    }
    return [...subs];
  }

  function hasSubjectInAnyGroup(subject: string): boolean {
    return groups.some((g) => g.members.includes(subject));
  }

  async function removeSubjectInternal(subject: string): Promise<boolean> {
    const nextGrants = grants.filter((g) => g.subject !== subject);
    const nextGroups = groups.map((g) => ({
      ...g,
      members: g.members.filter((m) => m !== subject),
    }));
    const changed =
      nextGrants.length !== grants.length ||
      nextGroups.some((g, i) => g.members.length !== groups[i]?.members.length);
    if (!changed) return false;
    if (hasAnyAdminUser() && !hasAnyAdminUserIn(nextGrants, nextGroups)) {
      throw httpError(409, "last_admin");
    }
    const scopes = new Set<string>(
      grants.filter((g) => g.subject === subject).map((g) => g.scope),
    );
    for (const g of groups) {
      if (g.members.includes(subject)) {
        for (const gr of grants) {
          if (gr.subject === groupSubject(g.id)) scopes.add(gr.scope);
        }
      }
    }
    grants = nextGrants;
    groups = nextGroups;
    await save();
    for (const scope of scopes) await notify(subject, scope);
    return true;
  }

  async function removeSubject(
    actor: Principal,
    subject: string,
  ): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return removeSubjectInternal(subject);
  }

  async function removeSubjectAsSystem(subject: string): Promise<boolean> {
    return removeSubjectInternal(subject);
  }

  async function removeScope(scope: string): Promise<void> {
    const affected = grants
      .filter((g) => g.scope === scope)
      .map((g) => g.subject);
    grants = grants.filter((g) => g.scope !== scope);
    passes = passes
      .map((p) => ({
        ...p,
        grants: p.grants.filter((g) => g.scope !== scope),
      }))
      .filter((p) => p.grants.length > 0);
    pairings = pairings.map((p) => ({
      ...p,
      grants: p.grants.filter((g) => g.scope !== scope),
    }));
    invites = invites
      .map((i) => ({
        ...i,
        grants: i.grants.filter((g) => g.scope !== scope),
      }))
      .filter((i) => i.grants.length > 0 || i.groups.length > 0);
    await save();
    for (const sub of new Set(affected)) await notify(sub, scope);
  }

  function listAccessLocks(actor: Principal): AccessLock[] {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return accessLocks.map((lock) => ({ ...lock }));
  }

  function initialGrantId(
    subject: string,
    scope: string,
    level: GrantLevel,
  ): string {
    const selector = JSON.stringify([subject, scope, level]);
    return `initial-${sha256(selector).slice(0, 24)}`;
  }

  function buildInitialGrants(
    inputs: readonly InitialGrantInput[],
  ): GrantRecord[] {
    const timestamp = new Date(nowMs()).toISOString();
    const byKey = new Map<string, GrantRecord>();
    for (const input of inputs) {
      const subject = input.subject.trim();
      const scope = input.scope.trim();
      if (!validSubject(subject)) throw httpError(400, "invalid_subject");
      if (isAuthMethodScope(scope) && !validAuthMethodSubject(subject)) {
        throw httpError(400, "invalid_subject");
      }
      const level = inputGrantLevel(input.level);
      const valid = [...new Set(input.roles)].filter((role) =>
        isValidRole(policy, scope, role),
      );
      if (valid.length === 0) continue;
      if (isAnyDeviceSubject(subject)) {
        validateDeviceGrants([{ scope, roles: valid }]);
      }
      const key = JSON.stringify([subject, scope, level]);
      const existing = byKey.get(key);
      if (existing) {
        existing.roles = [...new Set([...existing.roles, ...valid])];
        continue;
      }
      byKey.set(key, {
        id: initialGrantId(subject, scope, level),
        subject,
        scope,
        roles: valid,
        level,
        grantedBy: "system",
        created: timestamp,
      });
    }
    return [...byKey.values()];
  }

  function initialAccessLockId(input: AccessLockInput): string {
    const selector = JSON.stringify([
      input.scope ?? "",
      input.role ?? "",
      input.subject ?? "",
    ]);
    return `initial-${sha256(selector).slice(0, 24)}`;
  }

  function buildAccessLock(
    input: AccessLockInput,
    createdBy: string,
    id = randomId(),
  ): AccessLock {
    const scope = typeof input.scope === "string" ? input.scope.trim() : "";
    const role = typeof input.role === "string" ? input.role.trim() : "";
    const subject =
      typeof input.subject === "string" ? input.subject.trim() : "";
    if (subject && !validLockSubject(subject)) {
      throw httpError(400, "invalid_subject");
    }
    if (role && scope) {
      const validationScope = scope.endsWith(":") ? `${scope}*` : scope;
      if (!isValidRole(policy, validationScope, role)) {
        throw httpError(400, "invalid_role");
      }
    }
    return {
      id,
      ...(scope ? { scope } : {}),
      ...(role ? { role } : {}),
      ...(subject ? { subject } : {}),
      created: new Date(nowMs()).toISOString(),
      createdBy,
    };
  }

  async function createAccessLock(
    actor: Principal,
    input: AccessLockInput,
  ): Promise<AccessLock> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const lock = buildAccessLock(input, actorIdOf(actor));
    accessLocks = [...accessLocks, lock];
    await save();
    await notify("*", "*");
    return lock;
  }

  async function deleteAccessLock(
    actor: Principal,
    id: string,
  ): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const before = accessLocks.length;
    accessLocks = accessLocks.filter((lock) => lock.id !== id);
    if (accessLocks.length === before) return false;
    await save();
    await notify("*", "*");
    return true;
  }

  // --- Groups ---
  function listedGroupOf(group: GroupInfo): ListedGroup {
    return {
      ...group,
      members: [...group.members],
      grants: listSubjectGrants(groupSubject(group.id)),
    };
  }

  function listGroups(actor: Principal): ListedGroup[] {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return groups.map(listedGroupOf);
  }

  function listGroupsAsSystem(): ListedGroup[] {
    return groups.map(listedGroupOf);
  }

  async function createGroup(
    actor: Principal,
    rawName: string,
  ): Promise<ListedGroup> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const name = sanitizeLabel(rawName, "");
    if (!name) throw httpError(400, "invalid_name");
    if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
      throw httpError(409, "group_exists");
    }
    const group: GroupInfo = {
      id: randomId(),
      name,
      members: [],
      created: new Date(nowMs()).toISOString(),
    };
    groups = [...groups, group];
    await save();
    return listedGroupOf(group);
  }

  async function updateGroup(
    actor: Principal,
    id: string,
    update: { name?: string; addMembers?: string[]; removeMembers?: string[] },
  ): Promise<ListedGroup | undefined> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = groups.find((g) => g.id === id);
    if (!existing) return undefined;
    let nextName = existing.name;
    if (update.name !== undefined) {
      nextName = sanitizeLabel(update.name, "");
      if (!nextName) throw httpError(400, "invalid_name");
      if (
        groups.some(
          (g) => g.id !== id && g.name.toLowerCase() === nextName.toLowerCase(),
        )
      ) {
        throw httpError(409, "group_exists");
      }
    }
    const members = new Set(existing.members);
    const added: string[] = [];
    const removed: string[] = [];
    for (const m of update.addMembers ?? []) {
      if (!isUserSubject(m) && !isDeviceSubject(m)) {
        throw httpError(400, "invalid_member");
      }
      if (isDeviceSubject(m)) validateGroupForDevice(id);
      if (!members.has(m)) {
        members.add(m);
        added.push(m);
      }
    }
    for (const m of update.removeMembers ?? []) {
      if (members.delete(m)) removed.push(m);
    }
    const updated: GroupInfo = {
      ...existing,
      name: nextName,
      members: [...members],
    };
    const nextGroups = groups.map((g) => (g.id === id ? updated : g));
    if (hasAnyAdminUser() && !hasAnyAdminUserIn(grants, nextGroups)) {
      throw httpError(409, "last_admin");
    }
    groups = nextGroups;
    await save();
    const scopes = listSubjectGrants(groupSubject(id)).map((g) => g.scope);
    for (const m of [...added, ...removed]) {
      for (const s of scopes) await notify(m, s);
    }
    return listedGroupOf(updated);
  }

  async function deleteGroup(actor: Principal, id: string): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = groups.find((g) => g.id === id);
    if (!existing) return false;
    const nextGroups = groups.filter((g) => g.id !== id);
    const nextGrants = grants.filter((g) => g.subject !== groupSubject(id));
    if (hasAnyAdminUser() && !hasAnyAdminUserIn(nextGrants, nextGroups)) {
      throw httpError(409, "last_admin");
    }
    const scopes = listSubjectGrants(groupSubject(id)).map((g) => g.scope);
    groups = nextGroups;
    grants = nextGrants;
    invites = invites.map((i) => ({
      ...i,
      groups: i.groups.filter((gid) => gid !== id),
    }));
    await save();
    for (const m of existing.members) {
      for (const s of scopes) await notify(m, s);
    }
    return true;
  }

  // --- User Invites ---
  function listInvites(actor: Principal): InviteRecord[] {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return invites.map((i) => ({
      ...i,
      grants: i.grants.map((g) => ({ ...g })),
    }));
  }

  async function createInvite(
    actor: Principal,
    opts: CreateInviteOptions,
  ): Promise<InviteRecord> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return createSystemInvite(opts, actorIdOf(actor));
  }

  async function createSystemInvite(
    opts: CreateInviteOptions,
    createdBy = "system",
  ): Promise<InviteRecord> {
    const cleanedGrants = cleanGrantsInput(opts.grants);
    const cleanedGroups = [
      ...new Set(
        (opts.groups ?? []).filter((gid) => groups.some((g) => g.id === gid)),
      ),
    ];
    if (cleanedGrants.length === 0 && cleanedGroups.length === 0) {
      throw httpError(400, "empty_invite");
    }
    const invite: InviteRecord = {
      id: randomId(),
      kind: "user",
      label: sanitizeLabel(opts.label, "Account invite"),
      secret: randomSecret(),
      grants: cleanedGrants,
      groups: cleanedGroups,
      level: inputGrantLevel(opts.level),
      ...(opts.maxUses !== undefined &&
      Number.isInteger(opts.maxUses) &&
      opts.maxUses > 0
        ? { maxUses: opts.maxUses }
        : {}),
      uses: 0,
      ...(opts.expiresInMinutes !== undefined &&
      Number.isFinite(opts.expiresInMinutes) &&
      opts.expiresInMinutes > 0
        ? {
            expires: new Date(
              nowMs() + opts.expiresInMinutes * 60_000,
            ).toISOString(),
          }
        : {}),
      disabled: false,
      created: new Date(nowMs()).toISOString(),
      createdBy,
    };
    invites = [...invites, invite];
    await save();
    return invite;
  }

  function parseFutureExpiry(value: string): string {
    const time = Date.parse(value);
    if (!Number.isFinite(time) || time <= nowMs()) {
      throw httpError(400, "invalid_expiry");
    }
    return new Date(time).toISOString();
  }

  async function updateInvite(
    actor: Principal,
    id: string,
    patch: UpdateInviteOptions,
  ): Promise<InviteRecord | undefined> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = invites.find((i) => i.id === id);
    if (!existing) return undefined;
    const nextGrants =
      patch.grants !== undefined
        ? cleanGrantsInput(patch.grants)
        : existing.grants;
    const nextGroups =
      patch.groups !== undefined
        ? [...new Set(patch.groups)].map((gid) => {
            if (!groups.some((group) => group.id === gid)) {
              throw httpError(400, "invalid_group");
            }
            return gid;
          })
        : existing.groups;
    if (nextGrants.length === 0 && nextGroups.length === 0) {
      throw httpError(400, "empty_invite");
    }
    const updated: InviteRecord = {
      ...existing,
      grants: nextGrants,
      groups: nextGroups,
      ...(patch.label !== undefined
        ? { label: sanitizeLabel(patch.label, existing.label) }
        : {}),
      ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
      ...(patch.level !== undefined
        ? { level: inputGrantLevel(patch.level) }
        : {}),
    };
    if (patch.expires !== undefined) {
      if (patch.expires === null) delete updated.expires;
      else updated.expires = parseFutureExpiry(patch.expires);
    }
    if (patch.maxUses !== undefined) {
      if (patch.maxUses === null) delete updated.maxUses;
      else if (!Number.isInteger(patch.maxUses) || patch.maxUses <= 0) {
        throw httpError(400, "invalid_max_uses");
      } else updated.maxUses = patch.maxUses;
    }
    invites = invites.map((i) => (i.id === id ? updated : i));
    await save();
    return updated;
  }

  async function deleteInvite(actor: Principal, id: string): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const before = invites.length;
    invites = invites.filter((i) => i.id !== id);
    if (invites.length === before) return false;
    await save();
    return true;
  }

  function previewInvite(
    secret: string,
  ):
    | { ok: true; invite: Omit<InviteRecord, "secret"> }
    | { ok: false; status: number; error: string } {
    const invite = invites.find((i) => i.secret === secret);
    if (!invite) return { ok: false, status: 404, error: "invalid_invite" };
    if (bootstrapInviteUsed(invite))
      return { ok: false, status: 410, error: "bootstrap_used" };
    if (isExpired(invite.expires))
      return { ok: false, status: 404, error: "invalid_invite" };
    if (invite.disabled)
      return { ok: false, status: 403, error: "invite_disabled" };
    if (invite.maxUses !== undefined && invite.uses >= invite.maxUses)
      return { ok: false, status: 404, error: "invalid_invite" };
    const { secret: _s, ...pub } = invite;
    void _s;
    return { ok: true, invite: pub };
  }

  async function redeemInvite(
    secret: string,
    principal: Principal,
  ): Promise<
    | {
        ok: true;
        grants: PassGrant[];
        groups: string[];
        kind: "bootstrap" | "user";
      }
    | { ok: false; status: number; error: string }
  > {
    if (isPat(principal)) return { ok: false, status: 403, error: "forbidden" };
    if (!principal.user || !isUserPrincipalActive(principal)) {
      return { ok: false, status: 401, error: "sign_in_required" };
    }
    const invite = invites.find((i) => i.secret === secret);
    if (!invite) return { ok: false, status: 404, error: "invalid_invite" };
    if (bootstrapInviteUsed(invite))
      return { ok: false, status: 410, error: "bootstrap_used" };
    if (isExpired(invite.expires))
      return { ok: false, status: 404, error: "invalid_invite" };
    if (invite.disabled)
      return { ok: false, status: 403, error: "invite_disabled" };
    if (invite.maxUses !== undefined && invite.uses >= invite.maxUses)
      return { ok: false, status: 404, error: "invalid_invite" };

    const sub = userSubject(principal.user.id);
    invites = invites.map((i) =>
      i.id === invite.id ? { ...i, uses: i.uses + 1 } : i,
    );
    for (const g of invite.grants) {
      const level = inputGrantLevel(invite.level);
      const existing = grants.find(
        (item) =>
          item.subject === sub &&
          item.scope === g.scope &&
          grantLevel(item) === level,
      );
      const merged = [...new Set([...(existing?.roles ?? []), ...g.roles])];
      grants = [
        ...grants.filter(
          (item) =>
            !(
              item.subject === sub &&
              item.scope === g.scope &&
              grantLevel(item) === level
            ),
        ),
        {
          id: existing?.id ?? randomId(),
          subject: sub,
          scope: g.scope,
          roles: merged,
          level,
          grantedBy: invite.createdBy,
          created: existing?.created ?? new Date(nowMs()).toISOString(),
        },
      ];
    }
    if (invite.groups.length > 0) {
      const set = new Set(invite.groups);
      groups = groups.map((g) =>
        set.has(g.id) && !g.members.includes(sub)
          ? { ...g, members: [...g.members, sub] }
          : g,
      );
    }
    // Once a bootstrap invite is redeemed, remove any other stale bootstrap invites.
    if (invite.kind === "bootstrap") {
      invites = invites.filter((i) => i.kind !== "bootstrap");
    }
    await save();
    const notifiedScopes = new Set(invite.grants.map((g) => g.scope));
    for (const gid of invite.groups) {
      for (const g of listSubjectGrants(groupSubject(gid)))
        notifiedScopes.add(g.scope);
    }
    for (const s of notifiedScopes) await notify(sub, s);
    return {
      ok: true,
      grants: invite.grants,
      groups: invite.groups,
      kind: invite.kind,
    };
  }

  // --- Pass Links ---
  function listPasses(actor: Principal, scope?: string): PassLinkRecord[] {
    if (isPat(actor)) throw httpError(403, "forbidden");
    return passes.filter((p) => {
      if (scope && !p.grants.some((g) => grantScopeMatches(g.scope, scope))) {
        return false;
      }
      return p.grants.every((g) => canManageScope(actor, g.scope));
    });
  }

  function validatePassGrants(
    actor: Principal,
    cleaned: readonly PassGrant[],
  ): void {
    if (cleaned.length === 0) throw httpError(400, "empty_pass");
    for (const g of cleaned) {
      if (!canManageScope(actor, g.scope)) throw httpError(403, "forbidden");
      for (const r of g.roles) {
        if (isAdminGrant(policy, g.scope, r) || isAuthMethodScope(g.scope)) {
          throw httpError(400, "role_not_allowed_for_pass");
        }
      }
    }
  }

  async function createPass(
    actor: Principal,
    opts: CreatePassOptions,
  ): Promise<PassLinkRecord> {
    if (isPat(actor)) throw httpError(403, "forbidden");
    if (opts.level === "admin" && !isAuthAdmin(actor)) {
      throw httpError(403, "forbidden");
    }
    const cleaned = cleanGrantsInput(opts.grants);
    validatePassGrants(actor, cleaned);
    const mins =
      opts.expiresInMinutes !== undefined &&
      Number.isFinite(opts.expiresInMinutes) &&
      opts.expiresInMinutes > 0
        ? Math.min(Math.round(opts.expiresInMinutes), MAX_PASS_MINUTES)
        : DEFAULT_PASS_MINUTES;
    const record: PassLinkRecord = {
      id: randomId(),
      label: sanitizeLabel(opts.label, "Guest pass"),
      secret: randomSecret(),
      grants: cleaned,
      level: inputGrantLevel(opts.level),
      expires: new Date(nowMs() + mins * 60_000).toISOString(),
      disabled: false,
      created: new Date(nowMs()).toISOString(),
      createdBy: actorIdOf(actor),
    };
    passes = [...passes, record];
    await save();
    return record;
  }

  async function updatePass(
    actor: Principal,
    id: string,
    patch: UpdatePassOptions,
  ): Promise<PassLinkRecord | undefined> {
    if (isPat(actor)) throw httpError(403, "forbidden");
    const existing = passes.find((p) => p.id === id);
    if (!existing) return undefined;
    if (!existing.grants.every((g) => canManageScope(actor, g.scope))) {
      throw httpError(403, "forbidden");
    }
    if (patch.level === "admin" && !isAuthAdmin(actor)) {
      throw httpError(403, "forbidden");
    }
    const nextGrants =
      patch.grants !== undefined
        ? cleanGrantsInput(patch.grants)
        : existing.grants;
    if (patch.grants !== undefined) validatePassGrants(actor, nextGrants);
    const updated: PassLinkRecord = {
      ...existing,
      grants: nextGrants,
      ...(patch.label !== undefined
        ? { label: sanitizeLabel(patch.label, existing.label) }
        : {}),
      ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
      ...(patch.level !== undefined
        ? { level: inputGrantLevel(patch.level) }
        : {}),
    };
    if (patch.expires !== undefined) {
      const expires = parseFutureExpiry(patch.expires);
      if (Date.parse(expires) - nowMs() > MAX_PASS_MINUTES * 60_000) {
        throw httpError(400, "invalid_expiry");
      }
      updated.expires = expires;
    }
    passes = passes.map((p) => (p.id === id ? updated : p));
    await save();
    if (
      patch.disabled !== undefined ||
      patch.expires !== undefined ||
      patch.grants !== undefined ||
      patch.level !== undefined
    ) {
      const scopes = new Set([
        ...existing.grants.map((g) => g.scope),
        ...updated.grants.map((g) => g.scope),
      ]);
      for (const scope of scopes) await notify(`pass:${id}`, scope);
    }
    return updated;
  }

  async function deletePass(actor: Principal, id: string): Promise<boolean> {
    if (isPat(actor)) throw httpError(403, "forbidden");
    const existing = passes.find((p) => p.id === id);
    if (!existing) return false;
    if (!existing.grants.every((g) => canManageScope(actor, g.scope))) {
      throw httpError(403, "forbidden");
    }
    passes = passes.filter((p) => p.id !== id);
    await save();
    for (const g of existing.grants) await notify(`pass:${id}`, g.scope);
    return true;
  }

  function previewPass(
    secret: string,
  ):
    | { ok: true; pass: Omit<PassLinkRecord, "secret"> }
    | { ok: false; status: number; error: string } {
    const pass = passes.find((p) => p.secret === secret);
    if (!pass || isExpired(pass.expires))
      return { ok: false, status: 404, error: "invalid_pass" };
    if (pass.disabled)
      return { ok: false, status: 403, error: "pass_disabled" };
    const { secret: _s, ...pub } = pass;
    void _s;
    return { ok: true, pass: pub };
  }

  async function redeemPass(
    secret: string,
    principal: Principal,
  ): Promise<
    { ok: true; pass: PassInfo } | { ok: false; status: number; error: string }
  > {
    if (isPat(principal)) return { ok: false, status: 403, error: "forbidden" };
    const pass = passes.find((p) => p.secret === secret);
    if (!pass || isExpired(pass.expires))
      return { ok: false, status: 404, error: "invalid_pass" };
    if (pass.disabled)
      return { ok: false, status: 403, error: "pass_disabled" };
    return {
      ok: true,
      pass: {
        linkId: pass.id,
        label: pass.label,
        grants: pass.grants.map((g) => ({
          scope: g.scope,
          roles: [...g.roles],
        })),
        expires: pass.expires,
      },
    };
  }

  // --- Paired Devices ---
  function pairingStatus(pairing: PairingRecord): PairingStatus {
    if (pairing.redeemedDeviceId) return "redeemed";
    return pairing.used || isExpired(pairing.expires) ? "expired" : "pending";
  }

  function publicPairing(pairing: PairingRecord): PairingInfo {
    return {
      id: pairing.id,
      label: pairing.label,
      ...(pairing.reconnectDeviceId
        ? { reconnectDeviceId: pairing.reconnectDeviceId }
        : {}),
      ...(pairing.redeemedDeviceId
        ? { redeemedDeviceId: pairing.redeemedDeviceId }
        : {}),
      expires: pairing.expires,
      status: pairingStatus(pairing),
      created: pairing.created,
    };
  }

  function listDevices(actor: Principal): ListedDevice[] {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return devices.map((c) => {
      const sub = deviceSubject(c.id);
      return {
        device: publicDevice(c),
        grants: listSubjectGrants(sub),
        groups: groups.filter((g) => g.members.includes(sub)).map((g) => g.id),
        pairings: pairings
          .filter(
            (pairing) =>
              pairing.reconnectDeviceId === c.id ||
              pairing.redeemedDeviceId === c.id,
          )
          .map(publicPairing),
      };
    });
  }

  async function deletePairing(actor: Principal, id: string): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = pairings.find((pairing) => pairing.id === id);
    if (!existing) return false;
    pairings = pairings.filter((pairing) => pairing.id !== id);
    await save();
    return true;
  }

  function listDevicesAsSystem(): DeviceInfo[] {
    return devices.map(publicDevice);
  }

  function getDevice(id: string): DeviceInfo | undefined {
    const found = devices.find((c) => c.id === id);
    return found ? publicDevice(found) : undefined;
  }

  async function createDevice(
    actor: Principal,
    label: string,
  ): Promise<DeviceInfo> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const now = new Date(nowMs()).toISOString();
    const record: DeviceRecord = {
      id: randomId(),
      label: sanitizeLabel(label, "Device"),
      created: now,
      lastSeen: now,
    };
    devices = [...devices, record];
    await save();
    const pub = publicDevice(record);
    await options.onDeviceChanged?.(pub);
    return pub;
  }

  async function createDeviceAsSystem(
    label: string,
  ): Promise<{ token: string; device: DeviceInfo }> {
    const token = randomSecurityToken();
    const now = new Date(nowMs()).toISOString();
    const record: DeviceRecord = {
      id: randomId(),
      label: sanitizeLabel(label, "Device"),
      hash: sha256(token),
      created: now,
      lastSeen: now,
    };
    devices = [...devices, record];
    await save();
    const pub = publicDevice(record);
    await options.onDeviceChanged?.(pub);
    return { token, device: pub };
  }

  async function createPairing(
    actor: Principal,
    opts: CreatePairingOptions,
  ): Promise<PairingRecord> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    if (opts.extra !== undefined) {
      await options.validatePairingExtra?.(opts.extra);
    }
    const pairingMinutes =
      opts.expiresInMinutes !== undefined &&
      Number.isFinite(opts.expiresInMinutes) &&
      opts.expiresInMinutes > 0
        ? Math.min(Math.round(opts.expiresInMinutes), MAX_PAIRING_MINUTES)
        : PAIRING_TTL_MINUTES;
    const expires = new Date(nowMs() + pairingMinutes * 60_000).toISOString();
    if (opts.reconnectDeviceId) {
      const target = devices.find((c) => c.id === opts.reconnectDeviceId);
      if (!target) throw httpError(404, "not_found");
      const record: PairingRecord = {
        id: randomId(),
        secret: randomSecret(),
        label: target.label,
        reconnectDeviceId: target.id,
        grants: [],
        groups: [],
        level: inputGrantLevel(opts.level),
        ...(opts.extra !== undefined ? { extra: opts.extra } : {}),
        expires,
        used: false,
        created: new Date(nowMs()).toISOString(),
        createdBy: actorIdOf(actor),
      };
      pairings = [...pairings, record];
      await save();
      return record;
    }

    const cleanedGrants = cleanGrantsInput(opts.grants);
    validateDeviceGrants(cleanedGrants);
    const cleanedGroups = [
      ...new Set(
        (opts.groups ?? []).filter((gid) => groups.some((g) => g.id === gid)),
      ),
    ];
    for (const gid of cleanedGroups) validateGroupForDevice(gid);

    const record: PairingRecord = {
      id: randomId(),
      secret: randomSecret(),
      label: sanitizeLabel(opts.label, "Paired device"),
      grants: cleanedGrants,
      groups: cleanedGroups,
      level: inputGrantLevel(opts.level),
      ...(opts.extra !== undefined ? { extra: opts.extra } : {}),
      expires,
      used: false,
      created: new Date(nowMs()).toISOString(),
      createdBy: actorIdOf(actor),
    };
    pairings = [...pairings, record];
    await save();
    return record;
  }

  function previewPairing(
    secret: string,
  ):
    | { ok: true; pairing: Omit<PairingRecord, "secret"> }
    | { ok: false; status: number; error: string } {
    const pairing = pairings.find((p) => p.secret === secret);
    if (!pairing || pairing.used || isExpired(pairing.expires))
      return { ok: false, status: 404, error: "invalid_pairing" };
    const { secret: _s, ...pub } = pairing;
    void _s;
    return { ok: true, pairing: pub };
  }

  async function redeemPairing(
    secret: string,
    principal: Principal,
  ): Promise<
    | { ok: true; token: string; device: DeviceInfo }
    | { ok: false; status: number; error: string }
  > {
    if (isPat(principal)) return { ok: false, status: 403, error: "forbidden" };
    const pairing = pairings.find((p) => p.secret === secret);
    if (!pairing || pairing.used || isExpired(pairing.expires))
      return { ok: false, status: 404, error: "invalid_pairing" };

    const token = randomSecurityToken();
    const now = new Date(nowMs()).toISOString();

    if (pairing.reconnectDeviceId) {
      const target = devices.find((c) => c.id === pairing.reconnectDeviceId);
      if (!target) return { ok: false, status: 404, error: "invalid_pairing" };
      const rotated: DeviceRecord = {
        ...target,
        hash: sha256(token),
        lastSeen: now,
      };
      devices = devices.map((c) => (c.id === target.id ? rotated : c));
      const sub = deviceSubject(target.id);
      const pub = publicDevice(rotated);
      pairings = pairings.map((p) =>
        p.id === pairing.id
          ? { ...p, used: true, redeemedDeviceId: target.id }
          : p.reconnectDeviceId === target.id
            ? { ...p, used: true }
            : p,
      );
      await save();
      await runDevicePairedHook(pub, pairing.extra);
      for (const g of listSubjectGrants(sub)) await notify(sub, g.scope);
      await options.onDeviceChanged?.(pub);
      return { ok: true, token, device: pub };
    }

    const record: DeviceRecord = {
      id: randomId(),
      label: pairing.label,
      hash: sha256(token),
      created: now,
      lastSeen: now,
    };
    devices = [...devices, record];
    const sub = deviceSubject(record.id);
    for (const g of pairing.grants) {
      grants = [
        ...grants,
        {
          id: randomId(),
          subject: sub,
          scope: g.scope,
          roles: [...g.roles],
          level: inputGrantLevel(pairing.level),
          grantedBy: pairing.createdBy,
          created: now,
        },
      ];
    }
    const eligibleGroupIds = new Set<string>();
    const skippedGroups: string[] = [];
    for (const groupId of pairing.groups) {
      const group = groups.find((candidate) => candidate.id === groupId);
      if (!group) {
        skippedGroups.push(`${groupId} (deleted)`);
        continue;
      }
      const blockedRoles = deviceBlockedRoles(groupGrants(groupId));
      if (blockedRoles.length > 0) {
        skippedGroups.push(
          `${group.name} (${group.id}: ${blockedRoles
            .map(({ scope, role }) => `${scope}/${role}`)
            .join(", ")})`,
        );
        continue;
      }
      eligibleGroupIds.add(groupId);
    }
    if (skippedGroups.length > 0) {
      console.warn(
        `[musicociel/auth] Skipped unavailable or device-incompatible groups while redeeming pairing: ${skippedGroups.join("; ")}.`,
      );
    }
    if (eligibleGroupIds.size > 0) {
      groups = groups.map((g) =>
        eligibleGroupIds.has(g.id) && !g.members.includes(sub)
          ? { ...g, members: [...g.members, sub] }
          : g,
      );
    }
    const pub = publicDevice(record);
    pairings = pairings.map((p) =>
      p.id === pairing.id
        ? { ...p, used: true, redeemedDeviceId: record.id }
        : p,
    );
    await save();
    await runDevicePairedHook(pub, pairing.extra);
    await options.onDeviceChanged?.(pub);
    return { ok: true, token, device: pub };
  }

  async function runDevicePairedHook(
    device: DeviceInfo,
    extra: unknown,
  ): Promise<void> {
    try {
      await options.onDevicePaired?.(device, extra);
    } catch {
      console.warn(
        "[musicociel/auth] onDevicePaired failed after pairing; the device remains paired.",
      );
    }
  }

  async function writeDeviceLabel(
    id: string,
    label: string | undefined,
  ): Promise<DeviceInfo | undefined> {
    const existing = devices.find((c) => c.id === id);
    if (!existing) return undefined;
    const updated: DeviceRecord = {
      ...existing,
      label:
        label !== undefined
          ? sanitizeLabel(label, existing.label)
          : existing.label,
    };
    devices = devices.map((c) => (c.id === id ? updated : c));
    await save();
    const pub = publicDevice(updated);
    await options.onDeviceChanged?.(pub);
    return pub;
  }

  async function updateDevice(
    actor: Principal,
    id: string,
    patch: { label?: string },
  ): Promise<DeviceInfo | undefined> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return writeDeviceLabel(id, patch.label);
  }

  async function updateDeviceSelf(
    principal: Principal,
    patch: { label?: string },
  ): Promise<DeviceInfo | undefined> {
    const device = activeDeviceFor(principal);
    if (!device) return undefined;
    return writeDeviceLabel(device.id, patch.label);
  }

  async function disconnectDevice(
    actor: Principal,
    id: string,
  ): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = devices.find((c) => c.id === id);
    if (!existing || existing.hash === undefined) return false;
    const updated: DeviceRecord = { ...existing };
    delete updated.hash;
    devices = devices.map((c) => (c.id === id ? updated : c));
    await save();
    for (const grant of listSubjectGrants(deviceSubject(id))) {
      await notify(deviceSubject(id), grant.scope);
    }
    await options.onDeviceChanged?.(publicDevice(updated));
    return true;
  }

  async function revokeDevice(actor: Principal, id: string): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = devices.find((c) => c.id === id);
    if (!existing) return false;
    devices = devices.filter((c) => c.id !== id);
    await removeSubjectInternal(deviceSubject(id));
    await save();
    return true;
  }

  async function revokeDeviceSelf(principal: Principal): Promise<boolean> {
    const device = activeDeviceFor(principal);
    if (!device) return false;
    devices = devices.filter((c) => c.id !== device.id);
    await removeSubjectInternal(deviceSubject(device.id));
    await save();
    return true;
  }

  // --- HTTP Route Handler ---
  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    principalOverride?: Principal,
  ): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/auth/")) return false;
    const method = req.method ?? "GET";
    const secure = isSecure(req);
    const getPrincipal = () =>
      principalOverride ? Promise.resolve(principalOverride) : principalOf(req);

    try {
      if (authMutationRequiresElevation(method, pathname)) {
        const principal = await getPrincipal();
        if (principal.user && !isElevatedUser(principal.user)) {
          writeJson(res, 403, { error: "elevation_required" });
          return true;
        }
      }

      // --- Invites ---
      if (pathname === "/api/auth/invites" && method === "GET") {
        const principal = await getPrincipal();
        const invites = listInvites(principal).sort((a, b) =>
          b.created.localeCompare(a.created),
        );
        writeJson(
          res,
          200,
          paginate(
            invites,
            parsePageParams(url.searchParams),
            (invite) => invite.label,
          ),
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      if (pathname === "/api/auth/invites" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const level = bodyGrantLevel(body);
        if (!level) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const invite = await createInvite(principal, {
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          level,
          ...(Array.isArray(body.grants)
            ? { grants: body.grants as PassGrant[] }
            : {}),
          ...(Array.isArray(body.groups)
            ? {
                groups: body.groups.filter(
                  (g): g is string => typeof g === "string",
                ),
              }
            : {}),
          ...(typeof body.expiresInMinutes === "number"
            ? { expiresInMinutes: body.expiresInMinutes }
            : {}),
          ...(typeof body.maxUses === "number"
            ? { maxUses: body.maxUses }
            : {}),
        });
        writeJson(res, 201, { invite });
        return true;
      }
      if (pathname === "/api/auth/invites/preview" && method === "POST") {
        const body = await readRequestJson(req);
        if (!body || typeof body.secret !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const result = previewInvite(body.secret);
        if (!result.ok) {
          writeJson(res, result.status, { error: result.error });
          return true;
        }
        writeJson(res, 200, { invite: result.invite });
        return true;
      }
      if (pathname === "/api/auth/invites/redeem" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body || typeof body.secret !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const result = await redeemInvite(body.secret, principal);
        if (!result.ok) {
          writeJson(res, result.status, { error: result.error });
          return true;
        }
        writeJson(res, 200, result);
        return true;
      }
      const inviteMatch = /^\/api\/auth\/invites\/([^/]+)$/u.exec(pathname);
      if (inviteMatch) {
        const id = decodeURIComponent(inviteMatch[1]!);
        const principal = await getPrincipal();
        if (method === "GET") {
          const invite = listInvites(principal).find((item) => item.id === id);
          if (!invite) writeJson(res, 404, { error: "not_found" });
          else writeJson(res, 200, { invite });
          return true;
        }
        if (method === "PATCH") {
          const body = await readRequestJson(req);
          if (!body) {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
          const updated = await updateInvite(principal, id, {
            ...(typeof body.label === "string" ? { label: body.label } : {}),
            ...(typeof body.disabled === "boolean"
              ? { disabled: body.disabled }
              : {}),
            ...(body.level === "ordinary" || body.level === "admin"
              ? { level: body.level }
              : {}),
            ...(typeof body.expires === "string" || body.expires === null
              ? { expires: body.expires }
              : {}),
            ...(typeof body.maxUses === "number" || body.maxUses === null
              ? { maxUses: body.maxUses }
              : {}),
            ...(Array.isArray(body.grants)
              ? { grants: body.grants as PassGrant[] }
              : {}),
            ...(Array.isArray(body.groups)
              ? {
                  groups: body.groups.filter(
                    (group): group is string => typeof group === "string",
                  ),
                }
              : {}),
          });
          if (!updated) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          writeJson(res, 200, { invite: updated });
          return true;
        }
        if (method === "DELETE") {
          const deleted = await deleteInvite(principal, id);
          if (!deleted) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          res.writeHead(204, { "Cache-Control": "no-store" }).end();
          return true;
        }
      }

      // --- Pass Links & Ephemeral Pass Cookie ---
      if (pathname === "/api/auth/passes" && method === "GET") {
        const principal = await getPrincipal();
        const scope = url.searchParams.get("scope") ?? undefined;
        writeJson(
          res,
          200,
          paginate(
            listPasses(principal, scope),
            parsePageParams(url.searchParams),
            (passLink) => passLink.label,
          ),
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      if (pathname === "/api/auth/passes" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body || !Array.isArray(body.grants)) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const level = bodyGrantLevel(body);
        if (!level) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const pass = await createPass(principal, {
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          level,
          grants: body.grants as PassGrant[],
          ...(typeof body.expiresInMinutes === "number"
            ? { expiresInMinutes: body.expiresInMinutes }
            : {}),
        });
        writeJson(res, 201, { pass });
        return true;
      }
      if (pathname === "/api/auth/passes/preview" && method === "POST") {
        const body = await readRequestJson(req);
        if (!body || typeof body.secret !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const result = previewPass(body.secret);
        if (!result.ok) {
          writeJson(res, result.status, { error: result.error });
          return true;
        }
        writeJson(res, 200, { pass: result.pass });
        return true;
      }
      if (pathname === "/api/auth/passes/redeem" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body || typeof body.secret !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const result = await redeemPass(body.secret, principal);
        if (!result.ok) {
          writeJson(res, result.status, { error: result.error });
          return true;
        }
        const existingIds = (principal.passes ?? [])
          .map((p) => p.linkId)
          .filter((id) => id !== result.pass.linkId);
        const nextIds = [...existingIds, result.pass.linkId].slice(
          -MAX_PASSES_PER_COOKIE,
        );
        const maxAge = Math.max(
          60,
          Math.ceil((Date.parse(result.pass.expires) - nowMs()) / 1000),
        );
        writeJson(
          res,
          200,
          { pass: result.pass },
          {
            "Set-Cookie": formatAuthCookie(
              PASS_COOKIE_NAME,
              cookieSigner.signJson(PASS_COOKIE_NAME, nextIds),
              { maxAge, secure },
            ),
          },
        );
        return true;
      }
      if (pathname === "/api/auth/pass" && method === "DELETE") {
        res
          .writeHead(204, {
            "Cache-Control": "no-store",
            "Set-Cookie": formatAuthCookie(PASS_COOKIE_NAME, "", {
              maxAge: 0,
              secure,
            }),
          })
          .end();
        return true;
      }
      const passMatch = /^\/api\/auth\/passes\/([^/]+)$/u.exec(pathname);
      if (passMatch) {
        const id = decodeURIComponent(passMatch[1]!);
        const principal = await getPrincipal();
        if (method === "GET") {
          const pass = listPasses(principal).find((item) => item.id === id);
          if (!pass) writeJson(res, 404, { error: "not_found" });
          else writeJson(res, 200, { pass });
          return true;
        }
        if (method === "PATCH") {
          const body = await readRequestJson(req);
          if (!body) {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
          const updated = await updatePass(principal, id, {
            ...(typeof body.label === "string" ? { label: body.label } : {}),
            ...(typeof body.disabled === "boolean"
              ? { disabled: body.disabled }
              : {}),
            ...(body.level === "ordinary" || body.level === "admin"
              ? { level: body.level }
              : {}),
            ...(typeof body.expires === "string"
              ? { expires: body.expires }
              : {}),
            ...(Array.isArray(body.grants)
              ? { grants: body.grants as PassGrant[] }
              : {}),
          });
          if (!updated) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          writeJson(res, 200, { pass: updated });
          return true;
        }
        if (method === "DELETE") {
          const deleted = await deletePass(principal, id);
          if (!deleted) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          res.writeHead(204, { "Cache-Control": "no-store" }).end();
          return true;
        }
      }

      // --- Paired Devices ---
      if (pathname === "/api/auth/devices" && method === "GET") {
        const principal = await getPrincipal();
        const devices = listDevices(principal).sort((a, b) =>
          a.device.label.localeCompare(b.device.label),
        );
        writeJson(
          res,
          200,
          paginate(
            devices,
            parsePageParams(url.searchParams),
            ({ device }) => `${device.label} ${device.code}`,
          ),
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      if (pathname === "/api/auth/devices" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body || typeof body.label !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const device = await createDevice(principal, body.label);
        writeJson(res, 201, { device });
        return true;
      }
      if (pathname === "/api/auth/devices/pair" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        if (body.extra !== undefined && !isPlainJsonObject(body.extra)) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const level = bodyGrantLevel(body);
        if (!level) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const pairing = await createPairing(principal, {
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          level,
          ...(typeof body.reconnectDeviceId === "string"
            ? { reconnectDeviceId: body.reconnectDeviceId }
            : {}),
          ...(Array.isArray(body.grants)
            ? { grants: body.grants as PassGrant[] }
            : {}),
          ...(Array.isArray(body.groups)
            ? {
                groups: body.groups.filter(
                  (g): g is string => typeof g === "string",
                ),
              }
            : {}),
          ...(body.extra !== undefined ? { extra: body.extra } : {}),
          ...(typeof body.expiresInMinutes === "number"
            ? { expiresInMinutes: body.expiresInMinutes }
            : {}),
        });
        writeJson(res, 201, { pairing });
        return true;
      }
      const pairingStatusMatch = /^\/api\/auth\/devices\/pair\/([^/]+)$/u.exec(
        pathname,
      );
      if (pairingStatusMatch && method === "GET") {
        const principal = await getPrincipal();
        if (!isAuthAdmin(principal)) throw httpError(403, "forbidden");
        const id = decodeURIComponent(pairingStatusMatch[1]!);
        const pairing = pairings.find((candidate) => candidate.id === id);
        if (!pairing) {
          writeJson(res, 404, { error: "not_found" });
          return true;
        }
        const status = pairingStatus(pairing);
        const device = pairing.redeemedDeviceId
          ? getDevice(pairing.redeemedDeviceId)
          : undefined;
        writeJson(
          res,
          200,
          {
            status,
            ...(device ? { device } : {}),
          },
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      if (pairingStatusMatch && method === "DELETE") {
        const principal = await getPrincipal();
        const id = decodeURIComponent(pairingStatusMatch[1]!);
        const deleted = await deletePairing(principal, id);
        if (!deleted) {
          writeJson(res, 404, { error: "not_found" });
          return true;
        }
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
        return true;
      }
      if (pathname === "/api/auth/devices/pair/preview" && method === "POST") {
        const body = await readRequestJson(req);
        if (!body || typeof body.secret !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const result = previewPairing(body.secret);
        if (!result.ok) {
          writeJson(res, result.status, { error: result.error });
          return true;
        }
        writeJson(res, 200, { pairing: result.pairing });
        return true;
      }
      if (pathname === "/api/auth/devices/pair/redeem" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body || typeof body.secret !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const result = await redeemPairing(body.secret, principal);
        if (!result.ok) {
          writeJson(res, result.status, { error: result.error });
          return true;
        }
        writeJson(
          res,
          200,
          { device: result.device, token: result.token },
          {
            "Set-Cookie": formatAuthCookie(
              DEVICE_COOKIE_NAME,
              cookieSigner.sign(DEVICE_COOKIE_NAME, result.token),
              { maxAge: 365 * 24 * 60 * 60, secure },
            ),
          },
        );
        return true;
      }
      if (pathname === "/api/auth/device" && method === "PATCH") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body || typeof body.label !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const updated = await updateDeviceSelf(principal, {
          label: body.label,
        });
        if (!updated) {
          writeJson(res, 404, { error: "not_found" });
          return true;
        }
        writeJson(res, 200, { device: updated });
        return true;
      }
      if (pathname === "/api/auth/device" && method === "DELETE") {
        const principal = await getPrincipal();
        await revokeDeviceSelf(principal);
        res
          .writeHead(204, {
            "Cache-Control": "no-store",
            "Set-Cookie": formatAuthCookie(DEVICE_COOKIE_NAME, "", {
              maxAge: 0,
              secure,
            }),
          })
          .end();
        return true;
      }
      const disconnectMatch =
        /^\/api\/auth\/devices\/([^/]+)\/disconnect$/u.exec(pathname);
      if (disconnectMatch && method === "POST") {
        const principal = await getPrincipal();
        const disconnected = await disconnectDevice(
          principal,
          decodeURIComponent(disconnectMatch[1]!),
        );
        if (!disconnected) {
          writeJson(res, 404, { error: "not_found" });
          return true;
        }
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
        return true;
      }
      const clientMatch = /^\/api\/auth\/devices\/([^/]+)$/u.exec(pathname);
      if (clientMatch) {
        const id = decodeURIComponent(clientMatch[1]!);
        const principal = await getPrincipal();
        if (method === "GET") {
          const item = listDevices(principal).find(
            (candidate) => candidate.device.id === id,
          );
          if (!item) writeJson(res, 404, { error: "not_found" });
          else writeJson(res, 200, item);
          return true;
        }
        if (method === "PATCH") {
          const body = await readRequestJson(req);
          if (!body) {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
          const updated = await updateDevice(principal, id, {
            ...(typeof body.label === "string" ? { label: body.label } : {}),
          });
          if (!updated) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          writeJson(res, 200, { device: updated });
          return true;
        }
        if (method === "DELETE") {
          const deleted = await revokeDevice(principal, id);
          if (!deleted) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          res.writeHead(204, { "Cache-Control": "no-store" }).end();
          return true;
        }
      }

      // --- Grants ---
      if (pathname === "/api/auth/grants" && method === "GET") {
        const principal = await getPrincipal();
        const scope = url.searchParams.get("scope");
        const subject = url.searchParams.get("subject");
        if (subject) {
          if (!isAuthAdmin(principal)) throw httpError(403, "forbidden");
          writeJson(res, 200, { grants: listSubjectGrants(subject) });
          return true;
        }
        if (!scope) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        writeJson(res, 200, { grants: listScopeGrants(principal, scope) });
        return true;
      }
      if (pathname === "/api/auth/grants" && method === "PUT") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (
          !body ||
          typeof body.subject !== "string" ||
          typeof body.scope !== "string" ||
          !Array.isArray(body.roles) ||
          !body.roles.every((r) => typeof r === "string")
        ) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const level =
          body.level === "admin"
            ? "admin"
            : body.level === undefined || body.level === "ordinary"
              ? "ordinary"
              : undefined;
        if (!level) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        await setSubjectGrant(
          principal,
          body.subject,
          body.scope,
          body.roles as string[],
          level,
        );
        writeJson(res, 200, { ok: true });
        return true;
      }

      // --- Access locks ---
      if (pathname === "/api/auth/locks" && method === "GET") {
        const principal = await getPrincipal();
        writeJson(res, 200, { locks: listAccessLocks(principal) });
        return true;
      }
      if (pathname === "/api/auth/locks" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        for (const key of ["scope", "role", "subject"] as const) {
          if (body[key] !== undefined && typeof body[key] !== "string") {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
        }
        const lock = await createAccessLock(principal, {
          ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
          ...(typeof body.role === "string" ? { role: body.role } : {}),
          ...(typeof body.subject === "string"
            ? { subject: body.subject }
            : {}),
        });
        writeJson(res, 201, { lock });
        return true;
      }
      const lockMatch = /^\/api\/auth\/locks\/([^/]+)$/u.exec(pathname);
      if (lockMatch && method === "DELETE") {
        const principal = await getPrincipal();
        const deleted = await deleteAccessLock(
          principal,
          decodeURIComponent(lockMatch[1]!),
        );
        if (!deleted) {
          writeJson(res, 404, { error: "not_found" });
          return true;
        }
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
        return true;
      }

      // --- Groups ---
      if (pathname === "/api/auth/groups" && method === "GET") {
        const principal = await getPrincipal();
        const groups = listGroups(principal).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        writeJson(
          res,
          200,
          paginate(
            groups,
            parsePageParams(url.searchParams),
            (group) => group.name,
          ),
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      if (pathname === "/api/auth/groups" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readRequestJson(req);
        if (!body || typeof body.name !== "string") {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const group = await createGroup(principal, body.name);
        writeJson(res, 201, { group });
        return true;
      }
      const groupMatch = /^\/api\/auth\/groups\/([^/]+)$/u.exec(pathname);
      if (groupMatch) {
        const id = decodeURIComponent(groupMatch[1]!);
        const principal = await getPrincipal();
        if (method === "GET") {
          const group = listGroups(principal).find((item) => item.id === id);
          if (!group) writeJson(res, 404, { error: "not_found" });
          else writeJson(res, 200, { group });
          return true;
        }
        if (method === "PATCH") {
          const body = await readRequestJson(req);
          if (!body) {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
          const group = await updateGroup(principal, id, {
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(Array.isArray(body.addMembers)
              ? {
                  addMembers: body.addMembers.filter(
                    (m): m is string => typeof m === "string",
                  ),
                }
              : {}),
            ...(Array.isArray(body.removeMembers)
              ? {
                  removeMembers: body.removeMembers.filter(
                    (m): m is string => typeof m === "string",
                  ),
                }
              : {}),
          });
          if (!group) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          writeJson(res, 200, { group });
          return true;
        }
        if (method === "DELETE") {
          const deleted = await deleteGroup(principal, id);
          if (!deleted) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          res.writeHead(204, { "Cache-Control": "no-store" }).end();
          return true;
        }
      }

      return false;
    } catch (error) {
      const status =
        typeof error === "object" && error && "status" in error
          ? Number((error as { status: unknown }).status)
          : 500;
      const message = error instanceof Error ? error.message : "";
      const code = /^[a-z_]+$/u.test(message)
        ? message
        : status >= 500
          ? "internal_error"
          : "invalid_request";
      const body: { error: string } & ErrorDetails = { error: code };
      const details = error instanceof HttpError ? error.details : undefined;
      if (details?.blockedRoles) body.blockedRoles = details.blockedRoles;
      if (details?.devices) body.devices = details.devices;
      writeJson(
        res,
        Number.isInteger(status) ? status : 500,
        body,
        status === 413 ? BODY_TOO_LARGE_HEADERS : {},
      );
      return true;
    }
  }

  return {
    cookieSigner,
    policy,
    principalOf,
    can,
    effectiveRoles,
    isAdmin,
    isAuthActor,
    canManageScope,
    canManageAnyScope,
    hasAnyAdminUser,
    ensureBootstrapInvite,
    allowsLocalSignupForInvite,
    allowsOidcSignupForInvite,
    seedAdmins,
    grantSystem,
    setSubjectGrant,
    listScopeGrants,
    listSubjectGrants,
    listAccessLocks,
    createAccessLock,
    deleteAccessLock,
    lockedDirectorySubjects,
    listSubjectsWithGrants,
    hasSubjectInAnyGroup,
    removeSubject,
    removeSubjectAsSystem,
    removeScope,
    listGroups,
    listGroupsAsSystem,
    createGroup,
    updateGroup,
    deleteGroup,
    listInvites,
    createInvite,
    createSystemInvite,
    updateInvite,
    deleteInvite,
    previewInvite,
    redeemInvite,
    listPasses,
    createPass,
    updatePass,
    deletePass,
    previewPass,
    redeemPass,
    listDevices,
    listDevicesAsSystem,
    getDevice,
    createDevice,
    createDeviceAsSystem,
    createPairing,
    previewPairing,
    redeemPairing,
    deletePairing,
    updateDevice,
    updateDeviceSelf,
    disconnectDevice,
    revokeDevice,
    revokeDeviceSelf,
    handle,
    flush: () => saveQueue,
    reload,
  };
}
