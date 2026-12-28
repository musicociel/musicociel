import { createHash, randomBytes } from "node:crypto";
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
  bearerToken,
  clientCode,
  clientSubject,
  expandScopeRoles,
  groupSubject,
  isAdminGrant,
  isClientSubject,
  isGroupSubject,
  isUserSubject,
  isValidRole,
  manageRoleForScope,
  userSubject,
  validRolesForScope,
  validSubject,
  type AuthPolicy,
  type ClientInfo,
  type GroupInfo,
  type PassGrant,
  type PassInfo,
  type PatScope,
  type Principal,
} from "./index.js";
import { paginate, parsePageParams } from "./pagination.js";

export * from "./cookies.js";
export * from "./accounts.js";
export * from "./directory.js";
export * from "./merge.js";
export * from "./oidc.js";
export * from "./pagination.js";
export * from "./store.js";

export const CLIENT_COOKIE_NAME = "musicociel_client";
export const PASS_COOKIE_NAME = "musicociel_pass";

const DEFAULT_PASS_MINUTES = 24 * 60;
const MAX_PASS_MINUTES = 365 * 24 * 60;
const PAIRING_TTL_MINUTES = 10;
const PAIRING_STATUS_RETENTION_MS = 60 * 60_000;
const BOOTSTRAP_TTL_MINUTES = 15;
const MAX_PASSES_PER_COOKIE = 8;
const MAX_BODY_BYTES = 16 * 1024;

export interface GrantRecord {
  id: string;
  subject: string;
  scope: string;
  roles: string[];
  grantedBy: string;
  created: string;
}

export interface InviteRecord {
  id: string;
  kind: "bootstrap" | "user";
  label: string;
  secret: string;
  grants: PassGrant[];
  groups: string[];
  allowLocalSignup: boolean;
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
  expires: string;
  disabled: boolean;
  created: string;
  createdBy: string;
}

export interface PairingRecord {
  id: string;
  secret: string;
  label: string;
  kind?: string;
  reconnectClientId?: string;
  redeemedClientId?: string;
  grants: PassGrant[];
  groups: string[];
  extra?: unknown;
  expires: string;
  used: boolean;
  created: string;
  createdBy: string;
}

interface ClientRecord {
  id: string;
  label: string;
  kind?: string;
  hash: string;
  created: string;
  lastSeen: string;
}

export interface ListedClient {
  client: ClientInfo;
  grants: PassGrant[];
  groups: string[];
}

export interface ListedGroup extends GroupInfo {
  grants: PassGrant[];
}

export interface ScopeGrantEntry {
  subject: string;
  roles: string[];
}

export interface CreateInviteOptions {
  label?: string;
  grants?: PassGrant[];
  groups?: string[];
  allowLocalSignup?: boolean;
  expiresInMinutes?: number;
  maxUses?: number;
}

export interface CreatePassOptions {
  label?: string;
  grants: PassGrant[];
  expiresInMinutes?: number;
}

export interface CreatePairingOptions {
  label?: string;
  kind?: string;
  reconnectClientId?: string;
  grants?: PassGrant[];
  groups?: string[];
  extra?: unknown;
}

export interface AuthOptions {
  dataDir: string;
  policy: AuthPolicy;
  store?: AdminFileStore;
  cookieSigner?: CookieSigner;
  /** File holding the shared cookie key, instead of a generated one. */
  cookieSecretFile?: string;
  resolveUser?: (req: IncomingMessage) => Promise<Principal["user"]>;
  isUserActive?: (userId: string) => boolean;
  isUserPrincipalActive?: (principal: Principal) => boolean;
  onAccessChanged?: (subject: string, scope: string) => void | Promise<void>;
  onClientChanged?: (client: ClientInfo) => void | Promise<void>;
  validatePairingExtra?: (extra: unknown) => void | Promise<void>;
  onClientPaired?: (client: ClientInfo, extra: unknown) => void | Promise<void>;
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
  canManageAnyScope(principal: Principal): boolean;
  hasAnyAdminUser(): boolean;
  ensureBootstrapInvite(): Promise<InviteRecord | undefined>;
  allowsLocalSignupForInvite(secret: string): boolean;
  seedAdmins(subjects: readonly string[]): Promise<void>;
  grantSystem(subject: string, scope: string, roles: string[]): Promise<void>;
  setSubjectGrant(
    actor: Principal,
    subject: string,
    scope: string,
    roles: string[],
  ): Promise<void>;
  listScopeGrants(actor: Principal, scope: string): ScopeGrantEntry[];
  listSubjectGrants(subject: string): PassGrant[];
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
    patch: { label?: string; disabled?: boolean },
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
    patch: { label?: string; disabled?: boolean },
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
  // Paired clients
  listClients(actor: Principal): ListedClient[];
  listClientsAsSystem(): ClientInfo[];
  getClient(id: string): ClientInfo | undefined;
  createClientAsSystem(
    label: string,
    kind?: string,
  ): Promise<{ token: string; client: ClientInfo }>;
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
    | { ok: true; token: string; client: ClientInfo }
    | { ok: false; status: number; error: string }
  >;
  updateClient(
    actor: Principal,
    id: string,
    patch: { label?: string; kind?: string },
  ): Promise<ClientInfo | undefined>;
  revokeClient(actor: Principal, id: string): Promise<boolean>;
  revokeClientSelf(principal: Principal): Promise<boolean>;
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
  return randomBytes(12).toString("base64url");
}

function randomSecret(): string {
  return randomBytes(24).toString("base64url");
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

function formatCookie(
  name: string,
  value: string,
  options: { maxAge?: number; secure?: boolean } = {},
): string {
  const parts = [`${name}=${value}`, "HttpOnly", "SameSite=Lax", "Path=/"];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

function isSecureDefault(req: IncomingMessage): boolean {
  const proto = req.headers["x-forwarded-proto"];
  if (typeof proto === "string" && proto.split(",")[0]?.trim() === "https")
    return true;
  return Boolean((req.socket as { encrypted?: boolean }).encrypted);
}

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw httpError(413, "body_too_large");
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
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
    if (entry.scope === scope) {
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

export async function createAuth(options: AuthOptions): Promise<AuthEngine> {
  const { policy } = options;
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

  function serializeClient(c: ClientRecord): Omit<ClientRecord, "lastSeen"> {
    return {
      id: c.id,
      label: c.label,
      ...(c.kind ? { kind: c.kind } : {}),
      hash: c.hash,
      created: c.created,
    };
  }

  let clients: ClientRecord[] = [];
  let grants: GrantRecord[] = [];
  let groups: GroupInfo[] = [];
  let invites: InviteRecord[] = [];
  let passes: PassLinkRecord[] = [];
  let pairings: PairingRecord[] = [];

  let savedClients = new Map<string, string>();
  let savedGrants = new Map<string, string>();
  let savedGroups = new Map<string, string>();
  let savedInvites = new Map<string, string>();
  let savedPasses = new Map<string, string>();
  let savedPairings = new Map<string, string>();

  const clientLastSeen = new Map<string, string>();

  async function loadFromStore(
    hasUnsavedChanges: () => boolean = () => false,
  ): Promise<boolean> {
    const [
      loadedClients,
      loadedGrantFiles,
      loadedGroups,
      loadedInvites,
      loadedPasses,
      loadedPairings,
    ] = await Promise.all([
      readJsonEntities<Omit<ClientRecord, "lastSeen"> & { lastSeen?: string }>(
        store,
        "clients",
      ),
      readJsonEntities<ScopeGrantsFile>(store, "grants"),
      readJsonEntities<GroupInfo>(store, "groups"),
      readJsonEntities<InviteRecord>(store, "invites"),
      readJsonEntities<PassLinkRecord>(store, "passes"),
      readJsonEntities<PairingRecord>(store, "pairings"),
    ]);
    if (hasUnsavedChanges()) return false;
    clients = loadedClients.map((c) => ({
      ...c,
      lastSeen: clientLastSeen.get(c.id) ?? c.lastSeen ?? c.created,
    }));
    grants = loadedGrantFiles.flatMap((file) =>
      Array.isArray(file.records) ? file.records : [],
    );
    groups = loadedGroups;
    invites = loadedInvites;
    passes = loadedPasses;
    pairings = loadedPairings;

    savedClients = new Map(
      clients.map((c) => [
        `clients/${c.id}.json`,
        formatEntityJson(serializeClient(c)),
      ]),
    );
    savedGrants = new Map(
      groupGrantsByScope(grants).map((file) => [
        `grants/${scopeFileId(file.scope)}.json`,
        formatEntityJson(file),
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
            !policy.clientAllowed(grant.scope, role),
        )
        .map((role) => ({ scope: grant.scope, role })),
    );
  }

  function groupDevices(group: GroupInfo): GroupDevice[] {
    return group.members.filter(isClientSubject).map((subject) => {
      const id = subject.slice("client:".length);
      return {
        id,
        label: clients.find((client) => client.id === id)?.label ?? id,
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
    if (principal.client && !activeClientFor(principal)) return false;
    return !principal.passes?.length || activePassesFor(principal).length > 0;
  }

  function publicClient(c: ClientRecord): ClientInfo {
    return {
      id: c.id,
      code: clientCode(c.id),
      label: c.label,
      ...(c.kind ? { kind: c.kind } : {}),
      created: c.created,
      lastSeen: clientLastSeen.get(c.id) ?? c.lastSeen ?? c.created,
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
    const clientDiff = diffEntityChanges(
      "clients",
      savedClients,
      clients,
      (c) => c.id,
      serializeClient,
    );
    const grantDiff = diffEntityChanges(
      "grants",
      savedGrants,
      groupGrantsByScope(grants),
      (file) => scopeFileId(file.scope),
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
      ...clientDiff.changes,
      ...grantDiff.changes,
      ...groupDiff.changes,
      ...inviteDiff.changes,
      ...passDiff.changes,
      ...pairingDiff.changes,
    ];
    return {
      changes,
      markSaved() {
        savedClients = clientDiff.nextMap;
        savedGrants = grantDiff.nextMap;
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

  function activeClientFor(principal: Principal): ClientRecord | undefined {
    const id = principal.client?.id;
    if (!id) return undefined;
    const record = clients.find((c) => c.id === id);
    if (!record) return undefined;
    if (
      principal.clientTokenHash !== undefined &&
      record.hash !== principal.clientTokenHash
    ) {
      return undefined;
    }
    return record;
  }

  function directRolesForSubjects(
    subjects: readonly string[],
    scope: string,
  ): Set<string> {
    const set = new Set<string>();
    const subjectSet = new Set(subjects);
    for (const grant of grants) {
      if (grant.scope !== scope || !subjectSet.has(grant.subject)) continue;
      for (const r of grant.roles) set.add(r);
    }
    return set;
  }

  function userSubjectsOf(principal: Principal): string[] {
    if (!principal.user || !isUserPrincipalActive(principal)) return [];
    const sub = userSubject(principal.user.id);
    const result = new Set<string>([sub, "authenticated"]);
    const externalLower = new Set(
      principal.user.groups.map((g) => g.toLowerCase()),
    );
    for (const g of principal.user.groups) result.add(groupSubject(g));
    for (const group of groups) {
      if (
        group.members.includes(sub) ||
        externalLower.has(group.name.toLowerCase()) ||
        externalLower.has(group.id.toLowerCase())
      ) {
        result.add(groupSubject(group.id));
      }
    }
    return [...result];
  }

  function clientSubjectsOf(principal: Principal): string[] {
    const client = activeClientFor(principal);
    if (!client) return [];
    const sub = clientSubject(client.id);
    const result = new Set<string>([sub]);
    for (const group of groups) {
      if (group.members.includes(sub)) result.add(groupSubject(group.id));
    }
    return [...result];
  }

  function isUserGlobalAdmin(principal: Principal): boolean {
    const uSubs = userSubjectsOf(principal);
    if (uSubs.length === 0) return false;
    return directRolesForSubjects(uSubs, policy.admin.scope).has(
      policy.admin.role,
    );
  }

  function baseCan(principal: Principal, scope: string, role: string): boolean {
    if (!isValidRole(policy, scope, role)) return false;

    // 1. User subjects (only Users can be global admin)
    const uSubs = userSubjectsOf(principal);
    if (uSubs.length > 0) {
      const globalAdmin = directRolesForSubjects(uSubs, policy.admin.scope).has(
        policy.admin.role,
      );
      const uDirect = directRolesForSubjects(uSubs, scope);
      if (expandScopeRoles(policy, scope, uDirect, globalAdmin).has(role)) {
        return true;
      }
    }

    // 2. Paired Client subjects (never global admin; constrained by clientAllowed)
    if (
      !isAdminGrant(policy, scope, role) &&
      policy.clientAllowed(scope, role)
    ) {
      const cSubs = clientSubjectsOf(principal);
      if (cSubs.length > 0) {
        const cDirect = directRolesForSubjects(cSubs, scope);
        if (expandScopeRoles(policy, scope, cDirect, false).has(role)) {
          return true;
        }
      }
    }

    // 3. Ephemeral Passes (O(1) lookup against live PassLinkRecords; never admin; constrained by passAllowed)
    if (
      principal.passes?.length &&
      !isAdminGrant(policy, scope, role) &&
      policy.passAllowed(scope, role)
    ) {
      const passDirect = new Set<string>();
      for (const live of activePassesFor(principal)) {
        for (const g of live.grants) {
          if (g.scope !== scope) continue;
          for (const r of g.roles) {
            if (policy.passAllowed(scope, r)) passDirect.add(r);
          }
        }
      }
      if (expandScopeRoles(policy, scope, passDirect, false).has(role)) {
        return true;
      }
    }

    // 4. Anonymous grants
    const anonDirect = directRolesForSubjects(["anonymous"], scope);
    if (expandScopeRoles(policy, scope, anonDirect, false).has(role)) {
      return true;
    }

    return false;
  }

  function can(principal: Principal, scope: string, role: string): boolean {
    if (!isValidRole(policy, scope, role)) return false;
    if (principal.patScopes && principal.patScopes.length > 0) {
      if (!patAllows(policy, principal.patScopes, scope, role)) return false;
    }
    if (policy.restrict?.(principal, scope, role)) return false;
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
    if (principal.client) return clientSubject(principal.client.id);
    return "system";
  }

  function hasAnyAdminUserIn(
    candidateGrants: readonly GrantRecord[],
    candidateGroups: readonly GroupInfo[],
  ): boolean {
    for (const grant of candidateGrants) {
      if (
        grant.scope !== policy.admin.scope ||
        !grant.roles.includes(policy.admin.role)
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

  function validateClientGrants(targetGrants: readonly PassGrant[]): void {
    const blockedRoles = deviceBlockedRoles(targetGrants);
    if (blockedRoles.length > 0) {
      throw httpError(400, "role_not_allowed_for_client", { blockedRoles });
    }
  }

  function validateGroupForClient(groupId: string): void {
    const blockedRoles = deviceBlockedRoles(groupGrants(groupId));
    if (blockedRoles.length > 0) {
      throw httpError(400, "group_not_allowed_for_client", { blockedRoles });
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

    // 2. Paired Client (Bearer token, query token, or signed cookie)
    let clientToken: string | undefined;
    const headerToken = bearerToken(req.headers.authorization);
    if (headerToken && !headerToken.startsWith("mcpat_")) {
      clientToken = headerToken;
    } else if (tokenFromQuery && !tokenFromQuery.startsWith("mcpat_")) {
      clientToken = tokenFromQuery;
    } else if (cookies[CLIENT_COOKIE_NAME]) {
      const verified = cookieSigner.verify(
        CLIENT_COOKIE_NAME,
        cookies[CLIENT_COOKIE_NAME],
      );
      if (verified) clientToken = verified;
    }

    let client: ClientInfo | undefined;
    let clientTokenHash: string | undefined;
    if (clientToken) {
      const h = sha256(clientToken);
      const record = clients.find((c) => c.hash === h);
      if (record) {
        clientLastSeen.set(record.id, new Date(nowMs()).toISOString());
        client = publicClient(record);
        clientTokenHash = record.hash;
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
      ...(client ? { client } : {}),
      ...(clientTokenHash ? { clientTokenHash } : {}),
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
      allowLocalSignup: true,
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

  function allowsLocalSignupForInvite(secret: string): boolean {
    const invite = invites.find((i) => i.secret === secret);
    if (!invite || bootstrapInviteUsed(invite)) return false;
    if (invite.disabled || !invite.allowLocalSignup) return false;
    if (isExpired(invite.expires)) return false;
    if (invite.maxUses !== undefined && invite.uses >= invite.maxUses)
      return false;
    return true;
  }

  async function grantSystem(
    subject: string,
    scope: string,
    roles: string[],
  ): Promise<void> {
    if (!validSubject(subject)) throw httpError(400, "invalid_subject");
    const valid = roles.filter((r) => isValidRole(policy, scope, r));
    if (valid.length === 0) return;
    if (isClientSubject(subject)) {
      validateClientGrants([{ scope, roles: valid }]);
    }
    const existing = grants.find(
      (g) => g.subject === subject && g.scope === scope,
    );
    const merged = [...new Set([...(existing?.roles ?? []), ...valid])];
    grants = [
      ...grants.filter((g) => !(g.subject === subject && g.scope === scope)),
      {
        id: existing?.id ?? randomId(),
        subject,
        scope,
        roles: merged,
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
  ): Promise<void> {
    if (!validSubject(subject)) throw httpError(400, "invalid_subject");
    if (!canManageScope(actor, scope)) throw httpError(403, "forbidden");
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
    if (isClientSubject(subject)) {
      validateClientGrants([{ scope, roles }]);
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
      (g) => !(g.subject === subject && g.scope === scope),
    );
    if (roles.length > 0) {
      nextGrants.push({
        id: randomId(),
        subject,
        scope,
        roles,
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

  function listScopeGrants(actor: Principal, scope: string): ScopeGrantEntry[] {
    if (!canManageScope(actor, scope)) throw httpError(403, "forbidden");
    return grants
      .filter((g) => g.scope === scope && g.roles.length > 0)
      .map((g) => ({ subject: g.subject, roles: [...g.roles] }));
  }

  function listSubjectGrants(subject: string): PassGrant[] {
    return grants
      .filter((g) => g.subject === subject && g.roles.length > 0)
      .map((g) => ({ scope: g.scope, roles: [...g.roles] }));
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
      if (!isUserSubject(m) && !isClientSubject(m)) {
        throw httpError(400, "invalid_member");
      }
      if (isClientSubject(m)) validateGroupForClient(id);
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
    return invites
      .filter((i) => !isExpired(i.expires))
      .map((i) => ({ ...i, grants: i.grants.map((g) => ({ ...g })) }));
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
    if (
      cleanedGrants.length === 0 &&
      cleanedGroups.length === 0 &&
      !opts.allowLocalSignup
    ) {
      throw httpError(400, "empty_invite");
    }
    const invite: InviteRecord = {
      id: randomId(),
      kind: "user",
      label: sanitizeLabel(opts.label, "Account invite"),
      secret: randomSecret(),
      grants: cleanedGrants,
      groups: cleanedGroups,
      allowLocalSignup: Boolean(opts.allowLocalSignup),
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

  async function updateInvite(
    actor: Principal,
    id: string,
    patch: { label?: string; disabled?: boolean },
  ): Promise<InviteRecord | undefined> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = invites.find((i) => i.id === id);
    if (!existing) return undefined;
    const updated: InviteRecord = {
      ...existing,
      ...(patch.label !== undefined
        ? { label: sanitizeLabel(patch.label, existing.label) }
        : {}),
      ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
    };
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
      const existing = grants.find(
        (item) => item.subject === sub && item.scope === g.scope,
      );
      const merged = [...new Set([...(existing?.roles ?? []), ...g.roles])];
      grants = [
        ...grants.filter(
          (item) => !(item.subject === sub && item.scope === g.scope),
        ),
        {
          id: existing?.id ?? randomId(),
          subject: sub,
          scope: g.scope,
          roles: merged,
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
    const active = passes.filter((p) => !isExpired(p.expires));
    return active.filter((p) => {
      if (scope && !p.grants.some((g) => g.scope === scope)) return false;
      return p.grants.every((g) => canManageScope(actor, g.scope));
    });
  }

  async function createPass(
    actor: Principal,
    opts: CreatePassOptions,
  ): Promise<PassLinkRecord> {
    if (isPat(actor)) throw httpError(403, "forbidden");
    const cleaned = cleanGrantsInput(opts.grants);
    if (cleaned.length === 0) throw httpError(400, "empty_pass");
    for (const g of cleaned) {
      if (!canManageScope(actor, g.scope)) throw httpError(403, "forbidden");
      for (const r of g.roles) {
        if (
          isAdminGrant(policy, g.scope, r) ||
          !policy.passAllowed(g.scope, r)
        ) {
          throw httpError(400, "role_not_allowed_for_pass");
        }
      }
    }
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
    patch: { label?: string; disabled?: boolean },
  ): Promise<PassLinkRecord | undefined> {
    if (isPat(actor)) throw httpError(403, "forbidden");
    const existing = passes.find((p) => p.id === id);
    if (!existing) return undefined;
    if (!existing.grants.every((g) => canManageScope(actor, g.scope))) {
      throw httpError(403, "forbidden");
    }
    const updated: PassLinkRecord = {
      ...existing,
      ...(patch.label !== undefined
        ? { label: sanitizeLabel(patch.label, existing.label) }
        : {}),
      ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
    };
    passes = passes.map((p) => (p.id === id ? updated : p));
    await save();
    if (patch.disabled !== undefined) {
      for (const g of existing.grants) await notify(`pass:${id}`, g.scope);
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

  // --- Paired Clients ---
  function listClients(actor: Principal): ListedClient[] {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    return clients.map((c) => {
      const sub = clientSubject(c.id);
      return {
        client: publicClient(c),
        grants: listSubjectGrants(sub),
        groups: groups.filter((g) => g.members.includes(sub)).map((g) => g.id),
      };
    });
  }

  function listClientsAsSystem(): ClientInfo[] {
    return clients.map(publicClient);
  }

  function getClient(id: string): ClientInfo | undefined {
    const found = clients.find((c) => c.id === id);
    return found ? publicClient(found) : undefined;
  }

  async function createClientAsSystem(
    label: string,
    kind?: string,
  ): Promise<{ token: string; client: ClientInfo }> {
    const token = randomBytes(32).toString("base64url");
    const now = new Date(nowMs()).toISOString();
    const record: ClientRecord = {
      id: randomId(),
      label: sanitizeLabel(label, "Client"),
      ...(kind ? { kind } : {}),
      hash: sha256(token),
      created: now,
      lastSeen: now,
    };
    clients = [...clients, record];
    await save();
    const pub = publicClient(record);
    await options.onClientChanged?.(pub);
    return { token, client: pub };
  }

  async function createPairing(
    actor: Principal,
    opts: CreatePairingOptions,
  ): Promise<PairingRecord> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    if (opts.extra !== undefined) {
      await options.validatePairingExtra?.(opts.extra);
    }
    if (opts.reconnectClientId) {
      const target = clients.find((c) => c.id === opts.reconnectClientId);
      if (!target) throw httpError(404, "not_found");
      const record: PairingRecord = {
        id: randomId(),
        secret: randomSecret(),
        label: target.label,
        ...(target.kind ? { kind: target.kind } : {}),
        reconnectClientId: target.id,
        grants: [],
        groups: [],
        ...(opts.extra !== undefined ? { extra: opts.extra } : {}),
        expires: new Date(nowMs() + PAIRING_TTL_MINUTES * 60_000).toISOString(),
        used: false,
        created: new Date(nowMs()).toISOString(),
        createdBy: actorIdOf(actor),
      };
      pairings = [...pairings, record];
      await save();
      return record;
    }

    const cleanedGrants = cleanGrantsInput(opts.grants);
    validateClientGrants(cleanedGrants);
    const cleanedGroups = [
      ...new Set(
        (opts.groups ?? []).filter((gid) => groups.some((g) => g.id === gid)),
      ),
    ];
    for (const gid of cleanedGroups) validateGroupForClient(gid);

    const record: PairingRecord = {
      id: randomId(),
      secret: randomSecret(),
      label: sanitizeLabel(opts.label, "Paired device"),
      ...(opts.kind ? { kind: opts.kind } : {}),
      grants: cleanedGrants,
      groups: cleanedGroups,
      ...(opts.extra !== undefined ? { extra: opts.extra } : {}),
      expires: new Date(nowMs() + PAIRING_TTL_MINUTES * 60_000).toISOString(),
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
    | { ok: true; token: string; client: ClientInfo }
    | { ok: false; status: number; error: string }
  > {
    if (isPat(principal)) return { ok: false, status: 403, error: "forbidden" };
    const pairing = pairings.find((p) => p.secret === secret);
    if (!pairing || pairing.used || isExpired(pairing.expires))
      return { ok: false, status: 404, error: "invalid_pairing" };

    const token = randomBytes(32).toString("base64url");
    const now = new Date(nowMs()).toISOString();

    if (pairing.reconnectClientId) {
      const target = clients.find((c) => c.id === pairing.reconnectClientId);
      if (!target) return { ok: false, status: 404, error: "invalid_pairing" };
      const rotated: ClientRecord = {
        ...target,
        hash: sha256(token),
        lastSeen: now,
      };
      clients = clients.map((c) => (c.id === target.id ? rotated : c));
      const sub = clientSubject(target.id);
      const pub = publicClient(rotated);
      pairings = pairings.map((p) =>
        p.id === pairing.id
          ? { ...p, used: true, redeemedClientId: target.id }
          : p.reconnectClientId === target.id
            ? { ...p, used: true }
            : p,
      );
      await save();
      await runClientPairedHook(pub, pairing.extra);
      for (const g of listSubjectGrants(sub)) await notify(sub, g.scope);
      await options.onClientChanged?.(pub);
      return { ok: true, token, client: pub };
    }

    const record: ClientRecord = {
      id: randomId(),
      label: pairing.label,
      ...(pairing.kind ? { kind: pairing.kind } : {}),
      hash: sha256(token),
      created: now,
      lastSeen: now,
    };
    clients = [...clients, record];
    const sub = clientSubject(record.id);
    for (const g of pairing.grants) {
      grants = [
        ...grants,
        {
          id: randomId(),
          subject: sub,
          scope: g.scope,
          roles: [...g.roles],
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
    const pub = publicClient(record);
    pairings = pairings.map((p) =>
      p.id === pairing.id
        ? { ...p, used: true, redeemedClientId: record.id }
        : p,
    );
    await save();
    await runClientPairedHook(pub, pairing.extra);
    await options.onClientChanged?.(pub);
    return { ok: true, token, client: pub };
  }

  async function runClientPairedHook(
    client: ClientInfo,
    extra: unknown,
  ): Promise<void> {
    try {
      await options.onClientPaired?.(client, extra);
    } catch {
      console.warn(
        "[musicociel/auth] onClientPaired failed after pairing; the client remains paired.",
      );
    }
  }

  async function updateClient(
    actor: Principal,
    id: string,
    patch: { label?: string; kind?: string },
  ): Promise<ClientInfo | undefined> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = clients.find((c) => c.id === id);
    if (!existing) return undefined;
    const updated: ClientRecord = {
      id: existing.id,
      hash: existing.hash,
      created: existing.created,
      lastSeen: existing.lastSeen,
      label:
        patch.label !== undefined
          ? sanitizeLabel(patch.label, existing.label)
          : existing.label,
      ...(patch.kind !== undefined
        ? patch.kind
          ? { kind: patch.kind }
          : {}
        : existing.kind
          ? { kind: existing.kind }
          : {}),
    };
    clients = clients.map((c) => (c.id === id ? updated : c));
    await save();
    const pub = publicClient(updated);
    await options.onClientChanged?.(pub);
    return pub;
  }

  async function revokeClient(actor: Principal, id: string): Promise<boolean> {
    if (!isAuthAdmin(actor)) throw httpError(403, "forbidden");
    const existing = clients.find((c) => c.id === id);
    if (!existing) return false;
    clients = clients.filter((c) => c.id !== id);
    await removeSubjectInternal(clientSubject(id));
    await save();
    return true;
  }

  async function revokeClientSelf(principal: Principal): Promise<boolean> {
    const client = activeClientFor(principal);
    if (!client) return false;
    clients = clients.filter((c) => c.id !== client.id);
    await removeSubjectInternal(clientSubject(client.id));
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
        const body = await readJsonBody(req);
        if (!body) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const invite = await createInvite(principal, {
          ...(typeof body.label === "string" ? { label: body.label } : {}),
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
          ...(typeof body.allowLocalSignup === "boolean"
            ? { allowLocalSignup: body.allowLocalSignup }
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
        const body = await readJsonBody(req);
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
        const body = await readJsonBody(req);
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
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          if (!body) {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
          const updated = await updateInvite(principal, id, {
            ...(typeof body.label === "string" ? { label: body.label } : {}),
            ...(typeof body.disabled === "boolean"
              ? { disabled: body.disabled }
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
        writeJson(res, 200, { passes: listPasses(principal, scope) });
        return true;
      }
      if (pathname === "/api/auth/passes" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readJsonBody(req);
        if (!body || !Array.isArray(body.grants)) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const pass = await createPass(principal, {
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          grants: body.grants as PassGrant[],
          ...(typeof body.expiresInMinutes === "number"
            ? { expiresInMinutes: body.expiresInMinutes }
            : {}),
        });
        writeJson(res, 201, { pass });
        return true;
      }
      if (pathname === "/api/auth/passes/preview" && method === "POST") {
        const body = await readJsonBody(req);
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
        const body = await readJsonBody(req);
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
            "Set-Cookie": formatCookie(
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
            "Set-Cookie": formatCookie(PASS_COOKIE_NAME, "", {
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
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          if (!body) {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
          const updated = await updatePass(principal, id, {
            ...(typeof body.label === "string" ? { label: body.label } : {}),
            ...(typeof body.disabled === "boolean"
              ? { disabled: body.disabled }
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

      // --- Paired Clients ---
      if (pathname === "/api/auth/clients" && method === "GET") {
        const principal = await getPrincipal();
        const clients = listClients(principal).sort((a, b) =>
          a.client.label.localeCompare(b.client.label),
        );
        writeJson(
          res,
          200,
          paginate(
            clients,
            parsePageParams(url.searchParams),
            ({ client }) => `${client.label} ${client.code}`,
          ),
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      if (pathname === "/api/auth/clients/pair" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readJsonBody(req);
        if (!body) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        if (body.extra !== undefined && !isPlainJsonObject(body.extra)) {
          writeJson(res, 400, { error: "invalid_request" });
          return true;
        }
        const pairing = await createPairing(principal, {
          ...(typeof body.label === "string" ? { label: body.label } : {}),
          ...(typeof body.kind === "string" ? { kind: body.kind } : {}),
          ...(typeof body.reconnectClientId === "string"
            ? { reconnectClientId: body.reconnectClientId }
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
        });
        writeJson(res, 201, { pairing });
        return true;
      }
      const pairingStatusMatch = /^\/api\/auth\/clients\/pair\/([^/]+)$/u.exec(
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
        const status = pairing.redeemedClientId
          ? "redeemed"
          : pairing.used || isExpired(pairing.expires)
            ? "expired"
            : "pending";
        const client = pairing.redeemedClientId
          ? getClient(pairing.redeemedClientId)
          : undefined;
        writeJson(
          res,
          200,
          {
            status,
            ...(client ? { client } : {}),
          },
          { "Cache-Control": "no-store" },
        );
        return true;
      }
      if (pathname === "/api/auth/clients/pair/preview" && method === "POST") {
        const body = await readJsonBody(req);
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
      if (pathname === "/api/auth/clients/pair/redeem" && method === "POST") {
        const principal = await getPrincipal();
        const body = await readJsonBody(req);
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
          { client: result.client, token: result.token },
          {
            "Set-Cookie": formatCookie(
              CLIENT_COOKIE_NAME,
              cookieSigner.sign(CLIENT_COOKIE_NAME, result.token),
              { maxAge: 365 * 24 * 60 * 60, secure },
            ),
          },
        );
        return true;
      }
      if (pathname === "/api/auth/client" && method === "DELETE") {
        const principal = await getPrincipal();
        await revokeClientSelf(principal);
        res
          .writeHead(204, {
            "Cache-Control": "no-store",
            "Set-Cookie": formatCookie(CLIENT_COOKIE_NAME, "", {
              maxAge: 0,
              secure,
            }),
          })
          .end();
        return true;
      }
      const clientMatch = /^\/api\/auth\/clients\/([^/]+)$/u.exec(pathname);
      if (clientMatch) {
        const id = decodeURIComponent(clientMatch[1]!);
        const principal = await getPrincipal();
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          if (!body) {
            writeJson(res, 400, { error: "invalid_request" });
            return true;
          }
          const updated = await updateClient(principal, id, {
            ...(typeof body.label === "string" ? { label: body.label } : {}),
            ...(typeof body.kind === "string" ? { kind: body.kind } : {}),
          });
          if (!updated) {
            writeJson(res, 404, { error: "not_found" });
            return true;
          }
          writeJson(res, 200, { client: updated });
          return true;
        }
        if (method === "DELETE") {
          const deleted = await revokeClient(principal, id);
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
        const body = await readJsonBody(req);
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
        await setSubjectGrant(
          principal,
          body.subject,
          body.scope,
          body.roles as string[],
        );
        writeJson(res, 200, { ok: true });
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
        const body = await readJsonBody(req);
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
        if (method === "PATCH") {
          const body = await readJsonBody(req);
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
      writeJson(res, Number.isInteger(status) ? status : 500, body);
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
    canManageAnyScope,
    hasAnyAdminUser,
    ensureBootstrapInvite,
    allowsLocalSignupForInvite,
    seedAdmins,
    grantSystem,
    setSubjectGrant,
    listScopeGrants,
    listSubjectGrants,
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
    listClients,
    listClientsAsSystem,
    getClient,
    createClientAsSystem,
    createPairing,
    previewPairing,
    redeemPairing,
    updateClient,
    revokeClient,
    revokeClientSelf,
    handle,
    flush: () => saveQueue,
    reload,
  };
}
