import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  MAX_LINK_GRANTS,
  MAX_LINK_GROUPS,
  deviceSubject,
  groupSubject,
  isDeviceSubject,
  isGroupSubject,
  isUserSubject,
  userSubject,
  type DeviceInfo,
  type GroupInfo,
  type LinkTarget,
  type PatScope,
  type Principal,
} from "./index.js";

import {
  createCookieSigner,
  loadOrCreateCookieSecret,
  type CookieSigner,
} from "./cookies.js";
export * from "./accounts.js";
export * from "./cookies.js";
export * from "./oidc.js";

interface DeviceRecord {
  id: string;
  name: string;
  label?: string;
  hash: string;
  created: string;
  lastSeen: string;
}

export interface GrantRecord {
  id: string;
  subject: string;
  scope: string;
  rights: string[];
  grantedBy: string;
  link?: string;
  created: string;
  expires?: string;
}

export interface AccessLink {
  id: string;
  label: string;
  grants: LinkGrant[];
  groups: string[];
  target: LinkTarget;
  disabled: boolean;
  reconnectDevice?: string;
  secret: string;
  created: string;
  createdBy: string;
  expires?: string;
  /** Optional device grant duration in minutes (`null` = permanent, `undefined` = smart default). */
  grantDurationMinutes?: number | null;
  maxUses?: number;
  uses: number;
  revoked: boolean;
  redeemedBy: string[];
}

export interface LinkGrant {
  scope: string;
  rights: string[];
  grantedBy?: string;
}

export interface PublicLinkGrant {
  scope: string;
  rights: string[];
}

export type ManagedAccessLink = Omit<AccessLink, "redeemedBy" | "grants"> & {
  grants: PublicLinkGrant[];
  redeemedDeviceCount: number;
};

export type ListedAccessLink = Omit<
  AccessLink,
  "secret" | "redeemedBy" | "grants"
> & {
  grants: PublicLinkGrant[];
  secret?: string;
  manageable: boolean;
  redeemedDeviceCount: number;
};

export interface GrantInfo {
  scope: string;
  device: Pick<DeviceInfo, "id" | "code" | "name" | "label">;
  rights: string[];
  links: string[];
  linkLabels?: string[];
  expires?: string;
  protected: boolean;
}

export interface SubjectGrantInfo {
  scope: string;
  rights: string[];
}

export interface VisibleDevice {
  device: DeviceInfo;
  grants: GrantInfo[];
  groups: string[];
}

export interface VisibleDevices {
  scopes: string[];
  devices: VisibleDevice[];
}

export interface ListedGroup extends GroupInfo {
  grants: SubjectGrantInfo[];
}

export interface ManageRight {
  scope: string;
  right: string;
}

export interface CreateLinkOptions {
  label?: string;
  expiresInMinutes?: number;
  grantDurationMinutes?: number | null;
  maxUses?: number;
  groups?: string[];
  target?: LinkTarget;
}

export interface UpdateLinkOptions {
  label?: string;
  grants?: LinkGrant[];
  groups?: string[];
  target?: LinkTarget;
  disabled?: boolean;
  grantDurationMinutes?: number | null;
}

export interface RedeemResult {
  grants: LinkGrant[];
  groups: string[];
  target?: "device" | "user";
  alreadyRedeemed?: true;
  reconnected?: true;
  device?: DeviceInfo;
  token?: string;
}

export interface DeviceAuth {
  createDevice(name?: unknown): Promise<{ token: string; device: DeviceInfo }>;
  getDevice(id: string): DeviceInfo | undefined;
  listDevices(): DeviceInfo[];
  setDeviceLabel(
    principal: Principal,
    deviceId: string,
    label: string,
  ): Promise<DeviceInfo | undefined>;
  createReconnectLink(
    principal: Principal,
    deviceId: string,
  ): Promise<{ link: ManagedAccessLink; secret: string } | undefined>;
  revokeDevice(id: string): Promise<boolean>;
  principalOf(
    req: IncomingMessage,
    tokenFromQuery?: string,
  ): Promise<Principal>;
  principalOfToken(token: string | undefined): Promise<Principal>;
  has(principal: Principal, scope: string, right: string): boolean;
  hasAnyAdmin(): boolean;
  seedAdmins(subjects: readonly string[]): Promise<void>;
  rightsForDevice(deviceId: string, scope: string): Set<string>;
  effectiveRightsForDevice(deviceId: string, scope: string): Set<string>;
  rightsForSubject(subject: string, scope: string): Set<string>;
  listSubjectGrants(subject: string): SubjectGrantInfo[];
  listSubjectsWithGrants(prefix?: string): string[];
  hasSubjectInAnyGroup(subject: string): boolean;
  allowsLocalSignupForSecret(secret: string): boolean;
  redeemLink(
    secret: string,
    principal: Principal,
    requestedTarget?: "device" | "user",
    redeemOptions?: { consumeLocalSignup?: boolean },
  ): Promise<
    | { ok: true; result: RedeemResult }
    | { ok: false; status: number; error: string }
  >;
  removeSubject(principal: Principal, subject: string): Promise<boolean>;
  removeSubjectAsSystem(subject: string): Promise<boolean>;
  grant(
    deviceId: string,
    scope: string,
    rights: string[],
    options?: { grantedBy?: string; link?: string; expires?: string },
  ): Promise<void>;
  grantSubject(
    subject: string,
    scope: string,
    rights: string[],
    options?: { grantedBy?: string; link?: string; expires?: string },
  ): Promise<void>;
  editGrant(
    principal: Principal,
    deviceId: string,
    scope: string,
    edit: { add?: string[]; remove?: string[] },
  ): Promise<void>;
  editSubjectGrant(
    principal: Principal,
    subject: string,
    scope: string,
    edit: { add?: string[]; remove?: string[] },
  ): Promise<void>;
  listGrants(principal: Principal, scope: string): GrantInfo[];
  listVisibleDevices(
    principal: Principal,
    additionalDeviceIds?: readonly string[],
  ): VisibleDevices;
  listGroups(principal: Principal): ListedGroup[];
  createGroup(principal: Principal, name: string): Promise<ListedGroup>;
  updateGroup(
    principal: Principal,
    id: string,
    update: {
      name?: string;
      addMembers?: string[];
      removeMembers?: string[];
    },
  ): Promise<ListedGroup | undefined>;
  deleteGroup(principal: Principal, id: string): Promise<boolean>;
  createLink(
    principal: Principal,
    grants: LinkGrant[],
    options?: CreateLinkOptions,
  ): Promise<{ link: ManagedAccessLink; secret: string }>;
  createSystemLink(
    grants: LinkGrant[],
    options?: CreateLinkOptions,
  ): Promise<{ link: ManagedAccessLink; secret: string }>;
  listLinks(principal: Principal, scope?: string): Promise<ListedAccessLink[]>;
  updateLink(
    principal: Principal,
    id: string,
    update: UpdateLinkOptions,
  ): Promise<ManagedAccessLink | undefined>;
  rotateLink(
    principal: Principal,
    id: string,
  ): Promise<{ link: ManagedAccessLink; secret: string } | undefined>;
  revokeLink(principal: Principal, id: string): Promise<boolean>;
  revokeLinkDevices(
    principal: Principal,
    id: string,
  ): Promise<{ revokedCount: number } | undefined>;
  makeDeviceGrantsPermanent(
    principal: Principal,
    deviceId: string,
  ): Promise<boolean>;
  removeScope(scope: string): Promise<void>;
  scopesOf(deviceId: string, prefix: string): string[];
  cookieSigner: CookieSigner;
  flush(): Promise<void>;
  handle(
    req: IncomingMessage,
    res: ServerResponse,
    overridePrincipal?: Principal,
  ): Promise<boolean>;
}

export interface AuthOptions {
  dataDir: string;
  manageRightFor: (scope: string) => ManageRight;
  isProtected?: (scope: string, deviceId: string) => boolean;
  isValidRight?: (scope: string, right: string) => boolean;
  visibleDeviceIds?: (principal: Principal) => readonly string[];
  resolveUser?: (req: IncomingMessage) => Promise<Principal["user"]>;
  isUserPrincipalActive?: (principal: Principal) => boolean;
  expandRights?: (
    scope: string,
    direct: ReadonlySet<string>,
    directIn: (scope: string) => ReadonlySet<string>,
  ) => Set<string>;
  cookieSigner?: CookieSigner;
  /** Inactivity timeout for unlabelled non-admin devices in ms (default 90 days; 0 disables). */
  deviceIdleTtlMs?: number;
  /** Optional clock override for deterministic testing. */
  now?: () => number;
  onDeviceChanged?: (device: DeviceInfo) => void | Promise<void>;
  onGrantsChanged?: (subject: string, scope: string) => void | Promise<void>;
  onLinksChanged?: (scope: string) => void | Promise<void>;
}

export const DEVICE_COOKIE_NAME = "musicociel_device";
const WINDOW_MS = 60_000;
const BODY_LIMIT = 1024;
const LINK_BODY_LIMIT = 8 * 1024;
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;
const DEFAULT_DEVICE_IDLE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const DEFAULT_SESSION_GRANT_DURATION_MINUTES = 24 * 60;
const DEFAULT_DEVICE_GRANT_DURATION_MINUTES = 30 * 24 * 60;

export function deviceCode(id: string): string {
  const digest = createHash("sha256")
    .update(`musicociel-device:${id}`)
    .digest("hex")
    .toUpperCase();
  return `${digest.slice(0, 4)}-${digest.slice(4, 6)}`;
}

export function sanitizeDeviceName(value: unknown): string {
  if (typeof value !== "string") return "Guest";
  const cleaned = value.replace(/\p{C}/gu, "").trim();
  return Array.from(cleaned).slice(0, 60).join("") || "Guest";
}

export function sanitizeOptionalLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/\p{C}/gu, "").trim();
  const trimmed = Array.from(cleaned).slice(0, 60).join("");
  return trimmed || undefined;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomId(): string {
  return randomBytes(8).toString("hex");
}

function parseCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      const value = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return undefined;
}

function isSecureRequest(req: IncomingMessage): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  const forwarded = req.headers["x-forwarded-proto"];
  if (typeof forwarded === "string")
    return forwarded.split(",")[0]?.trim().toLowerCase() === "https";
  return false;
}

function deviceCookieHeader(
  req: IncomingMessage,
  token: string,
  signer: CookieSigner,
): string {
  const signed = signer.sign(DEVICE_COOKIE_NAME, token);
  return `${DEVICE_COOKIE_NAME}=${encodeURIComponent(signed)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}${isSecureRequest(req) ? "; Secure" : ""}`;
}

function tokenFromRequest(
  req: IncomingMessage,
  signer: CookieSigner,
  tokenFromQuery?: string,
): string | undefined {
  const authorization = req.headers.authorization;
  if (authorization?.startsWith("Bearer ")) return authorization.slice(7);
  if (tokenFromQuery) return tokenFromQuery;
  const raw = parseCookie(req, DEVICE_COOKIE_NAME);
  if (!raw) return undefined;
  return signer.verify(DEVICE_COOKIE_NAME, raw);
}

function validDevice(value: unknown): value is DeviceRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<DeviceRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    (record.label === undefined || typeof record.label === "string") &&
    typeof record.hash === "string" &&
    typeof record.created === "string" &&
    typeof record.lastSeen === "string"
  );
}

function validSubject(subject: unknown): subject is string {
  if (typeof subject !== "string" || !subject || subject.length > 200)
    return false;
  return (
    subject === "anonymous" ||
    subject === "authenticated" ||
    isDeviceSubject(subject) ||
    isUserSubject(subject) ||
    isGroupSubject(subject)
  );
}

function validGrant(value: unknown): value is GrantRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<GrantRecord>;
  return (
    typeof record.id === "string" &&
    validSubject(record.subject) &&
    typeof record.scope === "string" &&
    Array.isArray(record.rights) &&
    record.rights.every((right) => typeof right === "string") &&
    (record.grantedBy === undefined || typeof record.grantedBy === "string") &&
    typeof record.created === "string" &&
    (record.link === undefined || typeof record.link === "string") &&
    (record.expires === undefined || typeof record.expires === "string")
  );
}

function validGroup(value: unknown): value is GroupInfo {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<GroupInfo>;
  return (
    typeof record.id === "string" &&
    record.id.length > 0 &&
    typeof record.name === "string" &&
    record.name.length > 0 &&
    Array.isArray(record.members) &&
    record.members.every(
      (member) =>
        typeof member === "string" &&
        (isDeviceSubject(member) || isUserSubject(member)),
    ) &&
    typeof record.created === "string" &&
    (record.memberExpiries === undefined ||
      (typeof record.memberExpiries === "object" &&
        record.memberExpiries !== null &&
        Object.values(record.memberExpiries).every(
          (v) => typeof v === "string",
        )))
  );
}

function validLinkTarget(value: unknown): value is LinkTarget {
  return value === "any" || value === "user" || value === "device";
}

function validLinkGrant(value: unknown): value is LinkGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as Partial<LinkGrant>;
  const rights = cleanRights(grant.rights);
  return (
    typeof grant.scope === "string" &&
    grant.scope.length > 0 &&
    grant.scope.length <= 200 &&
    (grant.grantedBy === undefined || typeof grant.grantedBy === "string") &&
    rights !== undefined &&
    Array.isArray(grant.rights) &&
    rights.length === grant.rights.length &&
    rights.length > 0 &&
    rights.length <= 32 &&
    rights.every((right) => right.length <= 80)
  );
}

function validLink(value: unknown): value is AccessLink {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<AccessLink>;
  const grants = record.grants;
  const groups = record.groups ?? [];
  const scopes = Array.isArray(grants)
    ? grants.map((grant) =>
        grant && typeof grant === "object"
          ? (grant as Partial<LinkGrant>).scope
          : undefined,
      )
    : [];
  return (
    typeof record.id === "string" &&
    typeof record.label === "string" &&
    Array.isArray(grants) &&
    grants.length <= MAX_LINK_GRANTS &&
    grants.every(validLinkGrant) &&
    new Set(scopes).size === scopes.length &&
    Array.isArray(groups) &&
    groups.length <= MAX_LINK_GROUPS &&
    groups.every((group) => typeof group === "string" && group.length > 0) &&
    (grants.length >= 1 ||
      groups.length >= 1 ||
      typeof record.reconnectDevice === "string") &&
    (record.target === undefined || validLinkTarget(record.target)) &&
    (record.disabled === undefined || typeof record.disabled === "boolean") &&
    (record.reconnectDevice === undefined ||
      typeof record.reconnectDevice === "string") &&
    typeof record.secret === "string" &&
    typeof record.created === "string" &&
    typeof record.createdBy === "string" &&
    typeof record.uses === "number" &&
    (record.maxUses === undefined ||
      (Number.isInteger(record.maxUses) && record.maxUses > 0)) &&
    (record.expires === undefined || typeof record.expires === "string") &&
    typeof record.revoked === "boolean" &&
    Array.isArray(record.redeemedBy) &&
    record.redeemedBy.every((subject) => typeof subject === "string")
  );
}

async function loadArray<T>(
  path: string,
  validate: (value: unknown) => value is T,
): Promise<T[]> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`Could not read auth file ${path}`, { cause: error });
  }
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid JSON in auth file ${path}`, { cause: error });
  }
  if (!Array.isArray(value) || !value.every(validate))
    throw new Error(`Invalid data in auth file ${path}`);
  return value;
}

async function loadLinks(path: string): Promise<AccessLink[]> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`Could not read auth file ${path}`, { cause: error });
  }
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid JSON in auth file ${path}`, { cause: error });
  }
  if (!Array.isArray(value))
    throw new Error(`Invalid data in auth file ${path}`);
  return value.filter(validLink).map((link) => ({
    ...link,
    groups: link.groups ?? [],
    target: link.target ?? "any",
    disabled: link.disabled ?? false,
  }));
}

function writeJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  noStore = false,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...(noStore ? { "Cache-Control": "no-store" } : {}),
    ...extraHeaders,
  });
  res.end(JSON.stringify(value));
}

async function readBody(
  req: IncomingMessage,
  limit = BODY_LIMIT,
): Promise<Buffer | "too_large" | "aborted"> {
  req.pause();
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    let size = 0;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
    };
    const onData = (chunk: Buffer | string) => {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) {
        cleanup();
        resolve("too_large");
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = (cause: Error) => {
      cleanup();
      reject(cause);
    };
    const onAborted = () => {
      cleanup();
      resolve("aborted");
    };
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
    req.once("aborted", onAborted);
    req.resume();
  });
}

function parseObject(body: Buffer): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(body.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function cleanRights(value: unknown): string[] | undefined {
  if (
    !Array.isArray(value) ||
    !value.every((right) => typeof right === "string")
  )
    return undefined;
  const rights = [
    ...new Set(value.map((right) => right.trim()).filter(Boolean)),
  ];
  return rights.length === value.length ? rights : undefined;
}

function isExpiredAt(expires: string | undefined, now = Date.now()): boolean {
  return expires !== undefined && Date.parse(expires) <= now;
}

function forcesDeviceTarget(
  linkGrants: readonly LinkGrant[],
  reconnectDevice?: string,
): boolean {
  return (
    Boolean(reconnectDevice) ||
    linkGrants.some(
      (grant) => grant.scope === "server" && grant.rights.includes("display"),
    )
  );
}

export async function createDeviceAuth(
  options: AuthOptions,
): Promise<DeviceAuth> {
  const authDir = join(options.dataDir, "auth");
  const paths = {
    devices: join(authDir, "devices.json"),
    grants: join(authDir, "grants.json"),
    links: join(authDir, "links.json"),
    groups: join(authDir, "groups.json"),
  };
  await mkdir(authDir, { recursive: true, mode: 0o700 });
  const cookieSigner =
    options.cookieSigner ??
    createCookieSigner(await loadOrCreateCookieSecret(authDir));
  const [initialDevices, storedGrants, storedLinks, initialGroups] =
    await Promise.all([
      loadArray(paths.devices, validDevice),
      loadArray(paths.grants, validGrant),
      loadLinks(paths.links),
      loadArray(paths.groups, validGroup),
    ]);
  let devices = initialDevices;
  let groups = initialGroups;
  const isValidRight = (scope: string, right: string) =>
    options.isValidRight?.(scope, right) ?? true;
  let grants = storedGrants
    .map((grant) => ({
      ...grant,
      grantedBy: grant.grantedBy || "system",
      rights: grant.rights.filter((right) => isValidRight(grant.scope, right)),
    }))
    .filter((grant) => grant.rights.length > 0);
  let links = storedLinks
    .map((link) => ({
      ...link,
      grants: link.grants
        .map((grant) => ({
          ...grant,
          rights: grant.rights.filter((right) =>
            isValidRight(grant.scope, right),
          ),
        }))
        .filter((grant) => grant.rights.length > 0),
      groups: link.groups.filter((id) =>
        groups.some((group) => group.id === id),
      ),
    }))
    .filter(
      (link) =>
        link.grants.length > 0 ||
        link.groups.length > 0 ||
        Boolean(link.reconnectDevice),
    );
  let saveQueue: Promise<void> = Promise.resolve();
  const deviceAttempts = new Map<string, number[]>();
  const redeemFailures = new Map<string, number[]>();
  const lastSeenSaved = new Map<string, number>();

  async function atomicWrite(path: string, value: unknown): Promise<void> {
    const temporaryPath = `${path}.${randomId()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temporaryPath, path);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  function save(): Promise<void> {
    const next = saveQueue
      .catch(() => undefined)
      .then(async () => {
        await mkdir(authDir, { recursive: true, mode: 0o700 });
        const currentDevices = devices;
        const currentGrants = grants;
        const currentLinks = links;
        const currentGroups = groups;
        const persistedGrants = currentGrants.filter(
          (item) => !isExpired(item.expires),
        );
        const referencedLinks = new Set(
          persistedGrants.flatMap((item) => (item.link ? [item.link] : [])),
        );
        const persistedLinks = currentLinks.filter(
          (item) => !isExpired(item.expires) || referencedLinks.has(item.id),
        );
        // Persist a use before its grant, group membership, or rotated token so interruption can waste a use, never rights.
        await atomicWrite(paths.links, persistedLinks);
        await atomicWrite(paths.devices, currentDevices);
        await atomicWrite(paths.groups, currentGroups);
        await atomicWrite(paths.grants, persistedGrants);
        if (grants === currentGrants) grants = persistedGrants;
        if (links === currentLinks) links = persistedLinks;
      });
    saveQueue = next;
    return next;
  }

  function attemptsAllowed(
    bucket: Map<string, number[]>,
    address: string,
    limit: number,
  ): boolean {
    const now = Date.now();
    const recent = (bucket.get(address) ?? []).filter(
      (timestamp) => now - timestamp < WINDOW_MS,
    );
    if (recent.length >= limit) {
      bucket.set(address, recent);
      return false;
    }
    recent.push(now);
    bucket.set(address, recent);
    return true;
  }

  function attemptsOverLimit(
    bucket: Map<string, number[]>,
    address: string,
    limit: number,
  ): boolean {
    const now = Date.now();
    const recent = (bucket.get(address) ?? []).filter(
      (timestamp) => now - timestamp < WINDOW_MS,
    );
    bucket.set(address, recent);
    return recent.length >= limit;
  }

  function publicInfo(device: DeviceRecord): DeviceInfo {
    return {
      id: device.id,
      code: deviceCode(device.id),
      name: device.name,
      ...(device.label ? { label: device.label } : {}),
      created: device.created,
      lastSeen: device.lastSeen,
    };
  }

  const nowMs = options.now ?? Date.now;
  const isExpired = (expires: string | undefined) =>
    isExpiredAt(expires, nowMs());
  const deviceIdleTtlMs = options.deviceIdleTtlMs ?? DEFAULT_DEVICE_IDLE_TTL_MS;

  function isDeviceIdleExpired(device: DeviceRecord): boolean {
    if (deviceIdleTtlMs <= 0 || device.label) return false;
    const lastSeen = Date.parse(device.lastSeen);
    if (!Number.isFinite(lastSeen) || nowMs() - lastSeen < deviceIdleTtlMs)
      return false;
    if (rightsForSubject(deviceSubject(device.id), "server").has("admin"))
      return false;
    return true;
  }

  function deviceForPrincipal(principal: Principal): DeviceRecord | undefined {
    const id = principal.device?.id;
    if (!id) return undefined;
    const device = devices.find((device) => device.id === id);
    if (!device) return undefined;
    if (
      principal.deviceTokenHash !== undefined &&
      device.hash !== principal.deviceTokenHash
    )
      return undefined;
    if (isDeviceIdleExpired(device)) return undefined;
    return device;
  }

  function actorSubjectOf(principal: Principal): string | undefined {
    if (principal.user) return userSubject(principal.user.id);
    const device = deviceForPrincipal(principal);
    return device ? deviceSubject(device.id) : undefined;
  }

  function grantorForPrincipal(principal: Principal): string {
    if (principal.user) return userSubject(principal.user.id);
    const device = deviceForPrincipal(principal);
    return device ? device.id : "system";
  }

  function subjectsOf(principal: Principal): string[] {
    const subjects = new Set<string>(["anonymous"]);
    const device = deviceForPrincipal(principal);
    if (device) {
      const sub = deviceSubject(device.id);
      subjects.add(sub);
      for (const group of groups) {
        if (
          group.members.includes(sub) &&
          !isExpired(group.memberExpiries?.[sub])
        )
          subjects.add(groupSubject(group.id));
      }
    }
    if (
      principal.user &&
      (!options.isUserPrincipalActive ||
        options.isUserPrincipalActive(principal))
    ) {
      const sub = userSubject(principal.user.id);
      subjects.add(sub);
      subjects.add("authenticated");
      const externalGroups = new Set(
        principal.user.groups.map((name) => name.toLowerCase()),
      );
      for (const gName of principal.user.groups)
        subjects.add(groupSubject(gName));
      for (const group of groups) {
        if (
          group.members.includes(sub) ||
          externalGroups.has(group.name.toLowerCase()) ||
          externalGroups.has(group.id.toLowerCase())
        )
          subjects.add(groupSubject(group.id));
      }
    }
    return [...subjects];
  }

  function rightsForSubject(subject: string, scope: string): Set<string> {
    const result = new Set<string>();
    for (const grant of grants) {
      if (
        grant.subject === subject &&
        grant.scope === scope &&
        !isExpired(grant.expires)
      )
        for (const right of grant.rights) result.add(right);
    }
    return result;
  }

  function rightsForSubjects(
    subjects: readonly string[],
    scope: string,
  ): Set<string> {
    const result = new Set<string>();
    const subjectSet = new Set(subjects);
    for (const grant of grants) {
      if (
        subjectSet.has(grant.subject) &&
        grant.scope === scope &&
        !isExpired(grant.expires)
      )
        for (const right of grant.rights) result.add(right);
    }
    return result;
  }

  function effectiveRightsForSubjects(
    subjects: readonly string[],
    scope: string,
  ): Set<string> {
    const direct = rightsForSubjects(subjects, scope);
    return (
      options.expandRights?.(scope, direct, (requestedScope) =>
        rightsForSubjects(subjects, requestedScope),
      ) ?? direct
    );
  }

  function rightsForDevice(deviceId: string, scope: string): Set<string> {
    return rightsForSubject(deviceSubject(deviceId), scope);
  }

  function effectiveRightsForDevice(
    deviceId: string,
    scope: string,
  ): Set<string> {
    const device = devices.find((item) => item.id === deviceId);
    if (!device) return new Set();
    return effectiveRightsForSubjects(
      subjectsOf({ device: publicInfo(device) }),
      scope,
    );
  }

  function patAllowedRights(
    patScopes: readonly PatScope[],
    scope: string,
  ): Set<string> {
    const directFor = (requestedScope: string) => {
      const result = new Set<string>();
      for (const entry of patScopes) {
        if (entry.scope === requestedScope) {
          for (const right of entry.rights) result.add(right);
        }
      }
      return result;
    };
    const direct = directFor(scope);
    return options.expandRights?.(scope, direct, directFor) ?? direct;
  }

  function isSuperuser(principal: Principal): boolean {
    const subjects = subjectsOf(principal);
    if (!rightsForSubjects(subjects, "server").has("admin")) return false;
    if (principal.patScopes && principal.patScopes.length > 0) {
      return patAllowedRights(principal.patScopes, "server").has("admin");
    }
    return true;
  }

  function isAuthAdmin(principal: Principal): boolean {
    if (principal.patId !== undefined || principal.patScopes !== undefined)
      return false;
    return isSuperuser(principal);
  }

  function has(principal: Principal, scope: string, right: string): boolean {
    const explicitOnlyServerRight =
      scope === "server" && (right === "display" || right === "localSignup");
    if (principal.patScopes && principal.patScopes.length > 0) {
      const patRights = patAllowedRights(principal.patScopes, scope);
      const patSuper = patAllowedRights(principal.patScopes, "server").has(
        "admin",
      );
      if (!patRights.has(right) && !(patSuper && !explicitOnlyServerRight)) {
        return false;
      }
    }
    if (isSuperuser(principal) && !explicitOnlyServerRight) return true;
    const subjects = subjectsOf(principal);
    return effectiveRightsForSubjects(subjects, scope).has(right);
  }

  function hasAnyAdminIn(
    candidateDevices: readonly DeviceRecord[],
    candidateGrants: readonly GrantRecord[],
    candidateGroups: readonly GroupInfo[],
  ): boolean {
    const deviceIds = new Set(candidateDevices.map((d) => d.id));
    for (const grant of candidateGrants) {
      if (
        grant.scope !== "server" ||
        !grant.rights.includes("admin") ||
        isExpired(grant.expires)
      )
        continue;
      const sub = grant.subject;
      if (sub === "authenticated" || sub === "anonymous") return true;
      if (isUserSubject(sub)) return true;
      if (isDeviceSubject(sub)) {
        if (deviceIds.has(sub.slice("device:".length))) return true;
      }
      if (isGroupSubject(sub)) {
        const groupId = sub.slice("group:".length);
        const appGroup = candidateGroups.find((g) => g.id === groupId);
        if (!appGroup) {
          // External/seeded OIDC group name
          return true;
        }
        const hasValidMember = appGroup.members.some(
          (member) =>
            isUserSubject(member) ||
            (isDeviceSubject(member) &&
              deviceIds.has(member.slice("device:".length))),
        );
        if (hasValidMember) return true;
      }
    }
    return false;
  }

  function hasAnyAdmin(): boolean {
    return hasAnyAdminIn(devices, grants, groups);
  }

  async function notifyGrants(subject: string, scope: string): Promise<void> {
    try {
      await options.onGrantsChanged?.(subject, scope);
    } catch {
      // Persistence is authoritative; live refresh can be retried on reconnect.
    }
  }

  async function notifyGroupMembers(
    groupId: string,
    scopes: Iterable<string>,
  ): Promise<void> {
    const group = groups.find((g) => g.id === groupId);
    const scopeList = [...new Set(scopes)];
    for (const scope of scopeList)
      await notifyGrants(groupSubject(groupId), scope);
    if (!group) return;
    for (const member of group.members) {
      for (const scope of scopeList) await notifyGrants(member, scope);
    }
  }

  async function notifyDevice(device: DeviceInfo): Promise<void> {
    try {
      await options.onDeviceChanged?.(device);
    } catch {
      // Device updates remain committed if a listener fails.
    }
  }

  async function notifyLinks(scope: string): Promise<void> {
    try {
      await options.onLinksChanged?.(scope);
    } catch {
      // Link changes remain committed if a listener fails.
    }
  }

  async function createDevice(
    suppliedName?: unknown,
  ): Promise<{ token: string; device: DeviceInfo }> {
    const token = randomBytes(32).toString("base64url");
    const now = new Date(nowMs()).toISOString();
    const device: DeviceRecord = {
      id: randomId(),
      name: sanitizeDeviceName(suppliedName),
      hash: hash(token),
      created: now,
      lastSeen: now,
    };
    devices = [...devices, device];
    try {
      await save();
    } catch (error) {
      devices = devices.filter((item) => item !== device);
      throw error;
    }
    await notifyDevice(publicInfo(device));
    return { token, device: publicInfo(device) };
  }

  async function principalOfToken(
    token: string | undefined,
  ): Promise<Principal> {
    if (!token) return {};
    const tokenHash = hash(token);
    const device = devices.find((item) => item.hash === tokenHash);
    if (!device || isDeviceIdleExpired(device)) return {};
    const now = nowMs();
    const lastSaved = lastSeenSaved.get(device.id) ?? 0;
    if (now - lastSaved >= 60_000) {
      const updatedDevice = {
        ...device,
        lastSeen: new Date(now).toISOString(),
      };
      const nextDevices = devices.map((item) =>
        item.id === device.id ? updatedDevice : item,
      );
      devices = nextDevices;
      lastSeenSaved.set(device.id, now);
      void save().catch(() => {
        devices = devices.map((item) =>
          item === updatedDevice ? device : item,
        );
        if (lastSeenSaved.get(device.id) === now)
          lastSeenSaved.delete(device.id);
      });
      return {
        device: publicInfo(updatedDevice),
        deviceTokenHash: updatedDevice.hash,
      };
    }
    return { device: publicInfo(device), deviceTokenHash: device.hash };
  }

  async function principalOf(
    req: IncomingMessage,
    tokenFromQuery?: string,
  ): Promise<Principal> {
    const devicePrincipal = await principalOfToken(
      tokenFromRequest(req, cookieSigner, tokenFromQuery),
    );
    const user = options.resolveUser
      ? await options.resolveUser(req).catch(() => undefined)
      : undefined;
    return {
      ...(devicePrincipal.device
        ? {
            device: devicePrincipal.device,
            ...(devicePrincipal.deviceTokenHash !== undefined
              ? { deviceTokenHash: devicePrincipal.deviceTokenHash }
              : {}),
          }
        : {}),
      ...(user ? { user } : {}),
    };
  }

  async function grantSubject(
    subject: string,
    scope: string,
    rights: string[],
    grantOptions: {
      grantedBy?: string;
      link?: string;
      expires?: string;
    } = {},
  ): Promise<void> {
    if (!validSubject(subject))
      throw Object.assign(new Error("invalid_subject"), { status: 400 });
    const previous = grants;
    const link = grantOptions.link
      ? links.find((item) => item.id === grantOptions.link)
      : undefined;
    const linkGrant = link?.grants.find((item) => item.scope === scope);
    grants = grants.filter((item) => !isExpired(item.expires));
    grants = [
      ...grants,
      {
        id: randomId(),
        subject,
        scope,
        rights: [...new Set(rights)],
        grantedBy: grantOptions.link
          ? (linkGrant?.grantedBy ?? link?.createdBy ?? "system")
          : (grantOptions.grantedBy ?? "system"),
        created: new Date().toISOString(),
        ...(grantOptions.link ? { link: grantOptions.link } : {}),
        ...(grantOptions.expires ? { expires: grantOptions.expires } : {}),
      },
    ];
    try {
      await save();
    } catch (error) {
      grants = previous;
      throw error;
    }
    if (isGroupSubject(subject))
      await notifyGroupMembers(subject.slice("group:".length), [scope]);
    else await notifyGrants(subject, scope);
  }

  async function grant(
    deviceId: string,
    scope: string,
    rights: string[],
    grantOptions: {
      grantedBy?: string;
      link?: string;
      expires?: string;
    } = {},
  ): Promise<void> {
    return grantSubject(deviceSubject(deviceId), scope, rights, grantOptions);
  }

  async function seedAdmins(subjects: readonly string[]): Promise<void> {
    for (const raw of subjects) {
      const subject = raw.trim();
      if (!validSubject(subject))
        throw new Error(`Invalid admin subject: ${raw}`);
      if (!rightsForSubject(subject, "server").has("admin")) {
        await grantSubject(subject, "server", ["admin"], {
          grantedBy: "system",
        });
      }
    }
  }

  function canGrant(
    principal: Principal,
    scope: string,
    rights: string[],
  ): boolean {
    if (principal.patId !== undefined) return false;
    return (
      isSuperuser(principal) ||
      rights.every((right) => has(principal, scope, right))
    );
  }

  function requireManage(principal: Principal, scope: string): boolean {
    const required = options.manageRightFor(scope);
    return has(principal, required.scope, required.right);
  }

  function isProtectedFrom(
    principal: Principal,
    scope: string,
    deviceId: string,
  ): boolean {
    if (isSuperuser(principal)) return false;
    const actorDeviceId = deviceForPrincipal(principal)?.id;
    const actorSub = actorSubjectOf(principal);
    if (!actorSub) return false;
    if (actorDeviceId && actorDeviceId === deviceId) return false;
    if (options.isProtected?.(scope, deviceId)) return true;
    const manageRight = options.manageRightFor(scope);
    const targetGrantorIds = new Set([deviceId, deviceSubject(deviceId)]);
    return grants.some(
      (item) =>
        item.subject === actorSub &&
        item.scope === scope &&
        item.rights.includes(manageRight.right) &&
        targetGrantorIds.has(item.grantedBy) &&
        !isExpired(item.expires),
    );
  }

  function grantInfo(principal: Principal, scope: string): GrantInfo[] {
    const deviceIds = new Set(
      grants
        .filter(
          (item) =>
            item.scope === scope &&
            isDeviceSubject(item.subject) &&
            !isExpired(item.expires),
        )
        .map((item) => item.subject.slice("device:".length)),
    );
    return [...deviceIds].flatMap((deviceId) => {
      const device = devices.find((item) => item.id === deviceId);
      if (!device) return [];
      const sub = deviceSubject(deviceId);
      const matching = grants.filter(
        (item) =>
          item.subject === sub &&
          item.scope === scope &&
          !isExpired(item.expires),
      );
      const linkIds = [
        ...new Set(matching.flatMap((item) => (item.link ? [item.link] : []))),
      ];
      const linkLabels = linkIds
        .map((linkId) => links.find((l) => l.id === linkId)?.label)
        .filter((label): label is string => Boolean(label));
      const hasPermanent = matching.some((item) => !item.expires);
      const earliestExpiry = hasPermanent
        ? undefined
        : matching
            .map((item) => item.expires)
            .filter((value): value is string => Boolean(value))
            .sort()[0];
      return [
        {
          scope,
          device: {
            id: device.id,
            code: deviceCode(device.id),
            name: device.name,
            ...(device.label ? { label: device.label } : {}),
          },
          rights: [...rightsForDevice(deviceId, scope)],
          links: linkIds,
          ...(linkLabels.length > 0 ? { linkLabels } : {}),
          ...(earliestExpiry ? { expires: earliestExpiry } : {}),
          protected: isProtectedFrom(principal, scope, deviceId),
        },
      ];
    });
  }

  function listVisibleDevices(
    principal: Principal,
    additionalDeviceIds: readonly string[] = [],
  ): VisibleDevices {
    const scopes = [
      ...new Set([
        "server",
        ...grants
          .filter((grant) => !isExpired(grant.expires))
          .map((grant) => grant.scope),
      ]),
    ].filter((scope) => requireManage(principal, scope));
    const deviceIds = new Set(
      grants
        .filter(
          (grant) =>
            !isExpired(grant.expires) &&
            isDeviceSubject(grant.subject) &&
            scopes.includes(grant.scope),
        )
        .map((grant) => grant.subject.slice("device:".length)),
    );
    for (const id of additionalDeviceIds)
      if (devices.some((device) => device.id === id)) deviceIds.add(id);
    if (isSuperuser(principal))
      for (const device of devices) deviceIds.add(device.id);
    const superuser = isSuperuser(principal);
    return {
      scopes,
      devices: [...deviceIds].flatMap((id) => {
        const device = devices.find((item) => item.id === id);
        if (!device) return [];
        const sub = deviceSubject(id);
        return [
          {
            device: publicInfo(device),
            grants: scopes.map((scope) => {
              const grant = grantInfo(principal, scope).find(
                (item) => item.device.id === id,
              );
              return (
                grant ?? {
                  scope,
                  device: {
                    id: device.id,
                    code: deviceCode(device.id),
                    name: device.name,
                    ...(device.label ? { label: device.label } : {}),
                  },
                  rights: [],
                  links: [],
                  protected: false,
                }
              );
            }),
            groups: superuser
              ? groups
                  .filter((group) => group.members.includes(sub))
                  .map((group) => group.id)
              : [],
          },
        ];
      }),
    };
  }

  async function editSubjectGrant(
    principal: Principal,
    subject: string,
    scope: string,
    edit: { add?: string[]; remove?: string[] },
  ): Promise<void> {
    if (!validSubject(subject))
      throw Object.assign(new Error("invalid_subject"), { status: 400 });
    if (isGroupSubject(subject) && !isSuperuser(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    if (!requireManage(principal, scope))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    if (isDeviceSubject(subject)) {
      const deviceId = subject.slice("device:".length);
      if (!devices.some((device) => device.id === deviceId))
        throw Object.assign(new Error("not_found"), { status: 404 });
    } else if (isGroupSubject(subject)) {
      const groupId = subject.slice("group:".length);
      if (!groups.some((group) => group.id === groupId))
        throw Object.assign(new Error("not_found"), { status: 404 });
    }
    const add = [...new Set(edit.add ?? [])];
    const remove = [...new Set(edit.remove ?? [])];
    if (
      add.some((right) => remove.includes(right)) ||
      [...add, ...remove].some((right) => !isValidRight(scope, right))
    )
      throw Object.assign(new Error("invalid_grant"), { status: 400 });
    const changedRights = [...new Set([...add, ...remove])];
    if (!canGrant(principal, scope, changedRights))
      throw Object.assign(new Error("rights_subset"), { status: 403 });
    const previousMatching = grants.filter(
      (item) =>
        item.subject === subject &&
        item.scope === scope &&
        !isExpired(item.expires),
    );
    const manageRight = options.manageRightFor(scope);
    if (
      isDeviceSubject(subject) &&
      remove.includes(manageRight.right) &&
      isProtectedFrom(principal, scope, subject.slice("device:".length))
    )
      throw Object.assign(new Error("protected_admin"), { status: 403 });
    const ownDevice = deviceForPrincipal(principal);
    const ownSubjects = new Set([
      ...(ownDevice ? [deviceSubject(ownDevice.id)] : []),
      ...(principal.user ? [userSubject(principal.user.id)] : []),
    ]);
    if (
      ownSubjects.has(subject) &&
      has(principal, manageRight.scope, manageRight.right) &&
      remove.includes(manageRight.right)
    )
      throw Object.assign(new Error("self_lockout"), { status: 409 });

    const candidateGrants = grants.filter(
      (item) => !(item.subject === subject && item.scope === scope),
    );
    const removed = new Set(remove);
    const created = new Date().toISOString();
    for (const previousGrant of previousMatching) {
      const remaining = previousGrant.rights.filter(
        (right) => !removed.has(right),
      );
      if (remaining.length)
        candidateGrants.push({ ...previousGrant, rights: remaining });
    }
    const previousRights = new Set(
      previousMatching.flatMap((item) => item.rights),
    );
    const directRights = add.filter((right) => !previousRights.has(right));
    if (directRights.length)
      candidateGrants.push({
        id: randomId(),
        subject,
        scope,
        rights: directRights,
        grantedBy: grantorForPrincipal(principal),
        created,
      });

    if (
      scope === "server" &&
      remove.includes("admin") &&
      hasAnyAdmin() &&
      !hasAnyAdminIn(devices, candidateGrants, groups)
    )
      throw Object.assign(new Error("last_admin"), { status: 409 });

    const previous = grants;
    grants = candidateGrants;
    try {
      await save();
    } catch (error) {
      grants = previous;
      throw error;
    }
    if (isGroupSubject(subject))
      await notifyGroupMembers(subject.slice("group:".length), [scope]);
    else await notifyGrants(subject, scope);
  }

  async function editGrant(
    principal: Principal,
    deviceId: string,
    scope: string,
    edit: { add?: string[]; remove?: string[] },
  ): Promise<void> {
    return editSubjectGrant(principal, deviceSubject(deviceId), scope, edit);
  }

  function listGroupGrants(groupId: string): SubjectGrantInfo[] {
    const sub = groupSubject(groupId);
    const byScope = new Map<string, Set<string>>();
    for (const grant of grants) {
      if (grant.subject !== sub || isExpired(grant.expires)) continue;
      const set = byScope.get(grant.scope) ?? new Set<string>();
      for (const right of grant.rights) set.add(right);
      byScope.set(grant.scope, set);
    }
    return [...byScope].map(([scope, rights]) => ({
      scope,
      rights: [...rights],
    }));
  }

  function toListedGroup(group: GroupInfo): ListedGroup {
    return {
      ...group,
      members: [...group.members],
      grants: listGroupGrants(group.id),
    };
  }

  function listGroups(principal: Principal): ListedGroup[] {
    if (!isSuperuser(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    return groups.map(toListedGroup);
  }

  async function createGroup(
    principal: Principal,
    rawName: string,
  ): Promise<ListedGroup> {
    if (!isAuthAdmin(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const name = sanitizeOptionalLabel(rawName);
    if (!name) throw Object.assign(new Error("invalid_group"), { status: 400 });
    if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase()))
      throw Object.assign(new Error("group_exists"), { status: 409 });
    const group: GroupInfo = {
      id: randomId(),
      name,
      members: [],
      created: new Date().toISOString(),
    };
    const previous = groups;
    groups = [...groups, group];
    try {
      await save();
    } catch (error) {
      groups = previous;
      throw error;
    }
    return toListedGroup(group);
  }

  async function updateGroup(
    principal: Principal,
    id: string,
    update: {
      name?: string;
      addMembers?: string[];
      removeMembers?: string[];
    },
  ): Promise<ListedGroup | undefined> {
    if (!isAuthAdmin(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const existing = groups.find((g) => g.id === id);
    if (!existing) return undefined;
    let nextName = existing.name;
    if (update.name !== undefined) {
      const cleaned = sanitizeOptionalLabel(update.name);
      if (!cleaned)
        throw Object.assign(new Error("invalid_group"), { status: 400 });
      if (
        groups.some(
          (g) => g.id !== id && g.name.toLowerCase() === cleaned.toLowerCase(),
        )
      )
        throw Object.assign(new Error("group_exists"), { status: 409 });
      nextName = cleaned;
    }
    const addMembers = update.addMembers ?? [];
    const removeMembers = update.removeMembers ?? [];
    for (const member of [...addMembers, ...removeMembers]) {
      if (!isDeviceSubject(member) && !isUserSubject(member))
        throw Object.assign(new Error("invalid_member"), { status: 400 });
      if (
        isDeviceSubject(member) &&
        addMembers.includes(member) &&
        !devices.some((d) => d.id === member.slice("device:".length))
      )
        throw Object.assign(new Error("not_found"), { status: 404 });
    }
    const memberSet = new Set(existing.members);
    for (const m of addMembers) memberSet.add(m);
    for (const m of removeMembers) memberSet.delete(m);
    const updated: GroupInfo = {
      ...existing,
      name: nextName,
      members: [...memberSet],
    };
    const nextGroups = groups.map((g) => (g.id === id ? updated : g));
    if (
      removeMembers.length > 0 &&
      hasAnyAdmin() &&
      !hasAnyAdminIn(devices, grants, nextGroups)
    )
      throw Object.assign(new Error("last_admin"), { status: 409 });
    const previous = groups;
    groups = nextGroups;
    try {
      await save();
    } catch (error) {
      groups = previous;
      throw error;
    }
    const affectedScopes = listGroupGrants(id).map((g) => g.scope);
    for (const member of new Set([...addMembers, ...removeMembers])) {
      for (const scope of affectedScopes) await notifyGrants(member, scope);
    }
    return toListedGroup(updated);
  }

  async function deleteGroup(
    principal: Principal,
    id: string,
  ): Promise<boolean> {
    if (!isSuperuser(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const existing = groups.find((g) => g.id === id);
    if (!existing) return false;
    const sub = groupSubject(id);
    const nextGroups = groups.filter((g) => g.id !== id);
    const nextGrants = grants.filter((g) => g.subject !== sub);
    if (hasAnyAdmin() && !hasAnyAdminIn(devices, nextGrants, nextGroups))
      throw Object.assign(new Error("last_admin"), { status: 409 });
    const affectedScopes = listGroupGrants(id).map((g) => g.scope);
    const previousGroups = groups;
    const previousGrants = grants;
    const previousLinks = links;
    groups = nextGroups;
    grants = nextGrants;
    links = links.flatMap((link) => {
      const remainingGroups = link.groups.filter((gid) => gid !== id);
      if (
        link.grants.length === 0 &&
        remainingGroups.length === 0 &&
        !link.reconnectDevice
      )
        return [];
      return [{ ...link, groups: remainingGroups }];
    });
    try {
      await save();
    } catch (error) {
      groups = previousGroups;
      grants = previousGrants;
      links = previousLinks;
      throw error;
    }
    for (const member of existing.members) {
      for (const scope of affectedScopes) await notifyGrants(member, scope);
    }
    for (const scope of affectedScopes) await notifyGrants(sub, scope);
    return true;
  }

  async function setDeviceLabel(
    principal: Principal,
    deviceId: string,
    rawLabel: string,
  ): Promise<DeviceInfo | undefined> {
    if (!isSuperuser(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const existing = devices.find((item) => item.id === deviceId);
    if (!existing) return undefined;
    const label = sanitizeOptionalLabel(rawLabel);
    const updated: DeviceRecord = { ...existing };
    if (label) updated.label = label;
    else delete updated.label;
    const previous = devices;
    devices = devices.map((item) => (item.id === deviceId ? updated : item));
    try {
      await save();
    } catch (error) {
      devices = previous;
      throw error;
    }
    const info = publicInfo(updated);
    await notifyDevice(info);
    return info;
  }

  function normalizedLinkGrants(
    value: unknown,
    allowEmpty = false,
  ): LinkGrant[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_LINK_GRANTS)
      return undefined;
    if (!allowEmpty && value.length < 1) return undefined;
    const result: LinkGrant[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (!validLinkGrant(item) || seen.has(item.scope)) return undefined;
      const rights = rightsValidForRequest(item.rights, item.scope);
      if (!rights?.length) return undefined;
      seen.add(item.scope);
      result.push({ scope: item.scope, rights });
    }
    return result;
  }

  function normalizedLinkGroups(value: unknown): string[] | undefined {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_LINK_GROUPS)
      return undefined;
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (typeof item !== "string" || !item || seen.has(item)) return undefined;
      if (!groups.some((g) => g.id === item)) return undefined;
      seen.add(item);
      result.push(item);
    }
    return result;
  }

  function linkScopes(link: AccessLink): string[] {
    return link.grants.map(({ scope }) => scope);
  }

  function canManageGrants(
    principal: Principal,
    linkGrants: readonly LinkGrant[],
    linkGroups: readonly string[] = [],
  ): boolean {
    if (principal.patId !== undefined || principal.patScopes !== undefined)
      return false;
    if (linkGroups.length > 0 && !isSuperuser(principal)) return false;
    return linkGrants.every(
      ({ scope, rights }) =>
        requireManage(principal, scope) && canGrant(principal, scope, rights),
    );
  }

  function redeemedDeviceCountOf(link: AccessLink): number {
    const ids = new Set<string>();
    for (const sub of link.redeemedBy) {
      if (isDeviceSubject(sub)) {
        const deviceId = sub.slice("device:".length);
        if (devices.some((d) => d.id === deviceId)) ids.add(deviceId);
      }
    }
    return ids.size;
  }

  function deviceGrantExpiresAt(link: AccessLink): string | undefined {
    if (link.grantDurationMinutes === null) return undefined;
    if (
      typeof link.grantDurationMinutes === "number" &&
      Number.isFinite(link.grantDurationMinutes) &&
      link.grantDurationMinutes > 0
    ) {
      return new Date(
        nowMs() + link.grantDurationMinutes * 60_000,
      ).toISOString();
    }
    if (
      link.reconnectDevice ||
      link.grants.some(
        (g) =>
          g.scope === "server" &&
          (g.rights.includes("display") || g.rights.includes("admin")),
      )
    ) {
      return undefined;
    }
    const sessionOnly =
      link.grants.length > 0 &&
      link.grants.every((g) => g.scope.startsWith("session:"));
    const minutes = sessionOnly
      ? DEFAULT_SESSION_GRANT_DURATION_MINUTES
      : DEFAULT_DEVICE_GRANT_DURATION_MINUTES;
    return new Date(nowMs() + minutes * 60_000).toISOString();
  }

  function copyLink(link: AccessLink): ManagedAccessLink {
    const { redeemedBy, ...managed } = link;
    void redeemedBy;
    return {
      ...managed,
      grants: link.grants.map(({ scope, rights }) => ({
        scope,
        rights: [...rights],
      })),
      groups: [...link.groups],
      redeemedDeviceCount: redeemedDeviceCountOf(link),
    };
  }

  async function notifyLinkScopes(scopes: Iterable<string>): Promise<void> {
    for (const scope of new Set(scopes)) await notifyLinks(scope);
  }

  async function createLinkInternal(
    createdBy: string,
    grantor: string,
    normalizedGrants: LinkGrant[],
    normalizedGroups: string[],
    linkOptions: CreateLinkOptions & { reconnectDevice?: string } = {},
  ): Promise<{ link: ManagedAccessLink; secret: string }> {
    const expiresInMinutes = linkOptions.expiresInMinutes;
    const grantDurationMinutes = linkOptions.grantDurationMinutes;
    const maxUses = linkOptions.maxUses;
    if (
      (expiresInMinutes !== undefined &&
        (!Number.isFinite(expiresInMinutes) || expiresInMinutes <= 0)) ||
      (grantDurationMinutes !== undefined &&
        grantDurationMinutes !== null &&
        (!Number.isFinite(grantDurationMinutes) ||
          grantDurationMinutes <= 0)) ||
      (maxUses !== undefined && (!Number.isInteger(maxUses) || maxUses < 1))
    )
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    const target: LinkTarget = forcesDeviceTarget(
      normalizedGrants,
      linkOptions.reconnectDevice,
    )
      ? "device"
      : (linkOptions.target ?? "any");
    const secret = randomBytes(32).toString("base64url");
    const createdAt = Date.now();
    const cleanLabel = linkOptions.label
      ? sanitizeDeviceName(linkOptions.label)
      : "Access link";
    const link: AccessLink = {
      id: randomId(),
      label: cleanLabel,
      grants: normalizedGrants.map((grant) => ({
        ...grant,
        grantedBy: grantor,
      })),
      groups: [...normalizedGroups],
      target,
      disabled: false,
      ...(linkOptions.reconnectDevice
        ? { reconnectDevice: linkOptions.reconnectDevice }
        : {}),
      secret,
      created: new Date(createdAt).toISOString(),
      createdBy,
      uses: 0,
      revoked: false,
      redeemedBy: [],
      ...(expiresInMinutes !== undefined
        ? {
            expires: new Date(
              createdAt + expiresInMinutes * 60_000,
            ).toISOString(),
          }
        : {}),
      ...(grantDurationMinutes !== undefined ? { grantDurationMinutes } : {}),
      ...(maxUses !== undefined ? { maxUses } : {}),
    };
    links = [...links, link];
    try {
      await save();
    } catch (error) {
      links = links.filter((item) => item !== link);
      throw error;
    }
    await notifyLinkScopes(linkScopes(link));
    return { link: copyLink(link), secret };
  }

  async function createSystemLink(
    linkGrants: LinkGrant[],
    linkOptions: CreateLinkOptions = {},
  ): Promise<{ link: ManagedAccessLink; secret: string }> {
    const normalizedGroups = normalizedLinkGroups(linkOptions.groups);
    if (!normalizedGroups)
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    const normalized = normalizedLinkGrants(
      linkGrants,
      normalizedGroups.length > 0,
    );
    if (!normalized)
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    return createLinkInternal(
      "system",
      "system",
      normalized,
      normalizedGroups,
      linkOptions,
    );
  }

  async function createLink(
    principal: Principal,
    linkGrants: LinkGrant[],
    linkOptions: CreateLinkOptions = {},
  ): Promise<{ link: ManagedAccessLink; secret: string }> {
    const normalizedGroups = normalizedLinkGroups(linkOptions.groups);
    if (!normalizedGroups)
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    const normalized = normalizedLinkGrants(
      linkGrants,
      normalizedGroups.length > 0,
    );
    if (!normalized)
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    if (!canManageGrants(principal, normalized, normalizedGroups))
      throw Object.assign(new Error("rights_subset"), { status: 403 });
    if (
      linkOptions.target !== undefined &&
      !validLinkTarget(linkOptions.target)
    )
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    const grantor = grantorForPrincipal(principal);
    return createLinkInternal(
      grantor,
      grantor,
      normalized,
      normalizedGroups,
      linkOptions,
    );
  }

  async function createReconnectLink(
    principal: Principal,
    deviceId: string,
  ): Promise<{ link: ManagedAccessLink; secret: string } | undefined> {
    if (!isSuperuser(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const device = devices.find((item) => item.id === deviceId);
    if (!device) return undefined;
    const grantor = grantorForPrincipal(principal);
    const displayLabel = device.label ?? deviceCode(device.id);
    return createLinkInternal(grantor, grantor, [], [], {
      label: `Reconnect ${displayLabel}`,
      maxUses: 1,
      expiresInMinutes: 15,
      target: "device",
      reconnectDevice: deviceId,
    });
  }

  async function listLinks(
    principal: Principal,
    scope?: string,
  ): Promise<ListedAccessLink[]> {
    const superuser = isSuperuser(principal);
    return links
      .filter(
        (link) =>
          !link.reconnectDevice &&
          (scope === undefined ||
            link.grants.some((grant) => grant.scope === scope)) &&
          (link.groups.length === 0 || superuser) &&
          link.grants.every((grant) => requireManage(principal, grant.scope)) &&
          !link.revoked &&
          (!isExpired(link.expires) ||
            grants.some(
              (item) => item.link === link.id && !isExpired(item.expires),
            )),
      )
      .map((link) => {
        const { secret, redeemedBy, ...listed } = link;
        void redeemedBy;
        const manageable = canManageGrants(principal, link.grants, link.groups);
        return {
          ...listed,
          grants: link.grants.map(({ scope: grantScope, rights }) => ({
            scope: grantScope,
            rights: [...rights],
          })),
          groups: [...link.groups],
          ...(manageable ? { secret } : {}),
          manageable,
          redeemedDeviceCount: redeemedDeviceCountOf(link),
        };
      });
  }

  async function updateLink(
    principal: Principal,
    id: string,
    update: UpdateLinkOptions,
  ): Promise<ManagedAccessLink | undefined> {
    const link = links.find((item) => item.id === id && !item.revoked);
    if (!link) return undefined;
    if (!canManageGrants(principal, link.grants, link.groups))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    if (
      (update.grants !== undefined || update.groups !== undefined) &&
      isExpired(link.expires)
    )
      throw Object.assign(new Error("link_expired"), { status: 409 });
    const nextGroups =
      update.groups === undefined
        ? link.groups
        : normalizedLinkGroups(update.groups);
    if (!nextGroups)
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    const nextGrants =
      update.grants === undefined
        ? link.grants
        : normalizedLinkGrants(update.grants, nextGroups.length > 0);
    if (!nextGrants || (nextGrants.length === 0 && nextGroups.length === 0))
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    if (!canManageGrants(principal, nextGrants, nextGroups))
      throw Object.assign(new Error("rights_subset"), { status: 403 });
    if (update.target !== undefined && !validLinkTarget(update.target))
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    const grantor = grantorForPrincipal(principal);
    const updatedGrants = nextGrants.map((grant) => {
      const previous = link.grants.find((item) => item.scope === grant.scope);
      const rightsChanged =
        !previous ||
        previous.rights.length !== grant.rights.length ||
        previous.rights.some((right) => !grant.rights.includes(right));
      return rightsChanged
        ? { ...grant, grantedBy: grantor }
        : {
            ...grant,
            ...(previous.grantedBy !== undefined
              ? { grantedBy: previous.grantedBy }
              : {}),
          };
    });
    const nextTarget: LinkTarget = forcesDeviceTarget(
      updatedGrants,
      link.reconnectDevice,
    )
      ? "device"
      : (update.target ?? link.target);
    const updated: AccessLink = {
      ...link,
      ...(update.label !== undefined
        ? { label: sanitizeDeviceName(update.label) }
        : {}),
      ...(update.disabled !== undefined ? { disabled: update.disabled } : {}),
      target: nextTarget,
      grants: updatedGrants,
      groups: nextGroups,
    };
    const previousLinks = links;
    links = links.map((item) => (item.id === id ? updated : item));
    try {
      await save();
    } catch (error) {
      links = previousLinks;
      throw error;
    }
    await notifyLinkScopes([...linkScopes(link), ...linkScopes(updated)]);
    return copyLink(updated);
  }

  async function rotateLink(
    principal: Principal,
    id: string,
  ): Promise<{ link: ManagedAccessLink; secret: string } | undefined> {
    const link = links.find(
      (item) => item.id === id && !item.revoked && !isExpired(item.expires),
    );
    if (!link) return undefined;
    if (!canManageGrants(principal, link.grants, link.groups))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const secret = randomBytes(32).toString("base64url");
    const rotated = { ...link, secret };
    const previousLinks = links;
    links = links.map((item) => (item.id === id ? rotated : item));
    try {
      await save();
    } catch (error) {
      links = previousLinks;
      throw error;
    }
    await notifyLinkScopes(linkScopes(link));
    return { link: copyLink(rotated), secret };
  }

  async function revokeLink(
    principal: Principal,
    id: string,
  ): Promise<boolean> {
    const link = links.find((item) => item.id === id && !item.revoked);
    if (!link) return false;
    if (!canManageGrants(principal, link.grants, link.groups))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const previousLinks = links;
    links = links.map((item) =>
      item.id === id ? { ...item, revoked: true } : item,
    );
    try {
      await save();
    } catch (error) {
      links = previousLinks;
      throw error;
    }
    await notifyLinkScopes(linkScopes(link));
    return true;
  }

  async function revokeLinkDevices(
    principal: Principal,
    id: string,
  ): Promise<{ revokedCount: number } | undefined> {
    const link = links.find((item) => item.id === id);
    if (!link) return undefined;
    if (!canManageGrants(principal, link.grants, link.groups))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const deviceIds = new Set<string>();
    for (const sub of link.redeemedBy) {
      if (isDeviceSubject(sub)) deviceIds.add(sub.slice("device:".length));
    }
    for (const grant of grants) {
      if (grant.link === id && isDeviceSubject(grant.subject))
        deviceIds.add(grant.subject.slice("device:".length));
    }
    const admin = isAuthAdmin(principal);
    const linkGroupIds = new Set(link.groups);
    let revokedCount = 0;
    for (const deviceId of deviceIds) {
      const sub = deviceSubject(deviceId);
      const removedGrants = grants.filter(
        (g) =>
          g.subject === sub &&
          g.link === id &&
          (admin || requireManage(principal, g.scope)),
      );
      const nextGrants = grants.filter(
        (g) =>
          !(
            g.subject === sub &&
            g.link === id &&
            (admin || requireManage(principal, g.scope))
          ),
      );
      const nextGroups = admin
        ? groups.map((g) =>
            linkGroupIds.has(g.id)
              ? {
                  ...g,
                  members: g.members.filter((m) => m !== sub),
                }
              : g,
          )
        : groups;
      const hasRemainingAccess =
        nextGrants.some((g) => g.subject === sub && !isExpired(g.expires)) ||
        nextGroups.some((g) => g.members.includes(sub));
      const nextDevices =
        admin && !hasRemainingAccess
          ? devices.filter((d) => d.id !== deviceId)
          : devices;
      if (
        hasAnyAdmin() &&
        !hasAnyAdminIn(nextDevices, nextGrants, nextGroups)
      ) {
        continue;
      }
      const changed =
        removedGrants.length > 0 ||
        nextDevices.length !== devices.length ||
        nextGroups.some(
          (g, i) => g.members.length !== groups[i]?.members.length,
        );
      if (!changed) continue;
      const previousDevices = devices;
      const previousGrants = grants;
      const previousGroups = groups;
      const previousLinks = links;
      devices = nextDevices;
      grants = nextGrants;
      groups = nextGroups;
      links = links.map((item) =>
        item.id === id
          ? {
              ...item,
              redeemedBy: item.redeemedBy.filter((s) => s !== sub),
            }
          : item,
      );
      try {
        await save();
      } catch (error) {
        devices = previousDevices;
        grants = previousGrants;
        groups = previousGroups;
        links = previousLinks;
        throw error;
      }
      const affectedScopes = new Set(removedGrants.map((g) => g.scope));
      if (admin) {
        for (const gid of link.groups) {
          for (const g of listGroupGrants(gid)) affectedScopes.add(g.scope);
        }
      }
      for (const scope of affectedScopes) await notifyGrants(sub, scope);
      revokedCount += 1;
    }
    return { revokedCount };
  }

  async function makeDeviceGrantsPermanent(
    principal: Principal,
    deviceId: string,
  ): Promise<boolean> {
    if (!isAuthAdmin(principal))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    if (!devices.some((d) => d.id === deviceId)) return false;
    const sub = deviceSubject(deviceId);
    const previousGrants = grants;
    const previousGroups = groups;
    grants = grants.map((item) => {
      if (item.subject !== sub || !item.expires) return item;
      const { expires: _removed, ...permanent } = item;
      void _removed;
      return permanent;
    });
    groups = groups.map((group) => {
      if (!group.memberExpiries?.[sub]) return group;
      const nextExpiries = { ...group.memberExpiries };
      delete nextExpiries[sub];
      const { memberExpiries: _old, ...rest } = group;
      void _old;
      return Object.keys(nextExpiries).length > 0
        ? { ...rest, memberExpiries: nextExpiries }
        : rest;
    });
    try {
      await save();
    } catch (error) {
      grants = previousGrants;
      groups = previousGroups;
      throw error;
    }
    return true;
  }

  function linkGrantsLocalSignup(link: AccessLink): boolean {
    if (link.target === "device") return false;
    if (
      link.grants.some(
        (g) => g.scope === "server" && g.rights.includes("localSignup"),
      )
    )
      return true;
    for (const gid of link.groups) {
      if (rightsForSubject(groupSubject(gid), "server").has("localSignup"))
        return true;
    }
    return false;
  }

  function previewLink(
    secret: string,
    principal: Principal,
  ):
    | {
        label: string;
        target: LinkTarget;
        grants: PublicLinkGrant[];
        groups: Array<{ id: string; name: string }>;
        disabled: boolean;
        reconnect: boolean;
        requiresSignIn: boolean;
        allowLocalSignup: boolean;
      }
    | undefined {
    const link = links.find((item) => item.secret === secret);
    if (!link || link.revoked || isExpired(link.expires)) return undefined;
    if (link.maxUses !== undefined && link.uses >= link.maxUses)
      return undefined;
    return {
      label: link.label,
      target: link.target,
      grants: link.grants.map(({ scope, rights }) => ({
        scope,
        rights: [...rights],
      })),
      groups: link.groups.flatMap((gid) => {
        const g = groups.find((item) => item.id === gid);
        return g ? [{ id: g.id, name: g.name }] : [];
      }),
      disabled: link.disabled,
      reconnect: Boolean(link.reconnectDevice),
      requiresSignIn: link.target === "user" && !principal.user,
      allowLocalSignup: linkGrantsLocalSignup(link),
    };
  }

  function allowsLocalSignupForSecret(secret: string): boolean {
    const link = links.find((item) => item.secret === secret);
    if (!link || link.revoked || link.disabled || isExpired(link.expires))
      return false;
    if (link.maxUses !== undefined && link.uses >= link.maxUses) return false;
    return linkGrantsLocalSignup(link);
  }

  async function redeem(
    secret: string,
    principal: Principal,
    requestedTarget?: "device" | "user",
    redeemOptions?: { consumeLocalSignup?: boolean },
  ): Promise<
    | { ok: true; result: RedeemResult }
    | { ok: false; status: number; error: string }
  > {
    if (principal.patId !== undefined || principal.patScopes !== undefined)
      return { ok: false, status: 403, error: "forbidden" };
    const link = links.find((item) => item.secret === secret);
    if (!link || link.revoked || isExpired(link.expires))
      return { ok: false, status: 401, error: "invalid_link" };
    if (link.disabled)
      return { ok: false, status: 403, error: "link_disabled" };

    if (link.reconnectDevice) {
      if (link.maxUses !== undefined && link.uses >= link.maxUses)
        return { ok: false, status: 401, error: "invalid_link" };
      const targetDevice = devices.find((d) => d.id === link.reconnectDevice);
      if (!targetDevice)
        return { ok: false, status: 401, error: "invalid_link" };
      const newToken = randomBytes(32).toString("base64url");
      const now = new Date().toISOString();
      const updatedDevice: DeviceRecord = {
        ...targetDevice,
        hash: hash(newToken),
        lastSeen: now,
      };
      const previousDevices = devices;
      const previousLinks = links;
      devices = devices.map((item) =>
        item.id === targetDevice.id ? updatedDevice : item,
      );
      links = links.map((item) =>
        item.id === link.id
          ? {
              ...item,
              uses: item.uses + 1,
              revoked: true,
              redeemedBy: [...item.redeemedBy, deviceSubject(targetDevice.id)],
            }
          : item.reconnectDevice === targetDevice.id && !item.revoked
            ? { ...item, revoked: true }
            : item,
      );
      try {
        await save();
      } catch {
        devices = previousDevices;
        links = previousLinks;
        return { ok: false, status: 500, error: "internal_error" };
      }
      const info = publicInfo(updatedDevice);
      await notifyDevice(info);
      await notifyGrants(deviceSubject(targetDevice.id), "server");
      return {
        ok: true,
        result: {
          grants: [],
          groups: [],
          target: "device",
          reconnected: true,
          device: info,
          token: newToken,
        },
      };
    }

    let resolvedTarget: "device" | "user";
    if (link.target === "device") {
      resolvedTarget = "device";
    } else if (link.target === "user") {
      if (!principal.user)
        return { ok: false, status: 401, error: "sign_in_required" };
      resolvedTarget = "user";
    } else {
      if (requestedTarget === "user") {
        if (!principal.user)
          return { ok: false, status: 401, error: "sign_in_required" };
        resolvedTarget = "user";
      } else if (requestedTarget === "device") {
        resolvedTarget = "device";
      } else {
        resolvedTarget = principal.user ? "user" : "device";
      }
    }

    let subject: string;
    if (resolvedTarget === "user") {
      if (!principal.user)
        return { ok: false, status: 401, error: "sign_in_required" };
      subject = userSubject(principal.user.id);
    } else {
      const device = deviceForPrincipal(principal);
      if (!device) return { ok: false, status: 401, error: "unauthorized" };
      subject = deviceSubject(device.id);
    }

    if (link.redeemedBy.includes(subject)) {
      const currentGrants = new Map<string, Set<string>>();
      for (const grant of grants) {
        if (
          grant.link !== link.id ||
          grant.subject !== subject ||
          isExpired(grant.expires)
        )
          continue;
        const rights = currentGrants.get(grant.scope) ?? new Set<string>();
        for (const right of grant.rights) rights.add(right);
        currentGrants.set(grant.scope, rights);
      }
      const order = (scope: string) => {
        const index = link.grants.findIndex((grant) => grant.scope === scope);
        return index < 0 ? link.grants.length : index;
      };
      const currentGroups = link.groups.filter((gid) =>
        groups.find((g) => g.id === gid)?.members.includes(subject),
      );
      return {
        ok: true,
        result: {
          grants: [...currentGrants]
            .sort(([a], [b]) => order(a) - order(b))
            .map(([scope, rights]) => ({
              scope,
              rights: [...rights],
            })),
          groups: currentGroups,
          target: resolvedTarget,
          alreadyRedeemed: true,
        },
      };
    }

    if (link.maxUses !== undefined && link.uses >= link.maxUses)
      return { ok: false, status: 401, error: "invalid_link" };

    const previousLinks = links;
    const previousGrants = grants;
    const previousGroups = groups;
    links = links.map((item) =>
      item.id === link.id
        ? {
            ...item,
            uses: item.uses + 1,
            redeemedBy: [...item.redeemedBy, subject],
          }
        : item,
    );
    const grantExpires =
      resolvedTarget === "device" ? deviceGrantExpiresAt(link) : undefined;
    const persistedLinkGrants = redeemOptions?.consumeLocalSignup
      ? link.grants
          .map((grant) =>
            grant.scope === "server"
              ? {
                  ...grant,
                  rights: grant.rights.filter((r) => r !== "localSignup"),
                }
              : grant,
          )
          .filter((grant) => grant.rights.length > 0)
      : link.grants;
    grants = [
      ...grants,
      ...persistedLinkGrants.map(({ scope, rights, grantedBy }) => ({
        id: randomId(),
        subject,
        scope,
        rights: [...rights],
        grantedBy: grantedBy ?? link.createdBy,
        link: link.id,
        created: new Date(nowMs()).toISOString(),
        ...(grantExpires ? { expires: grantExpires } : {}),
      })),
    ];
    if (link.groups.length > 0) {
      const targetGroupSet = new Set(link.groups);
      groups = groups.map((group) => {
        if (!targetGroupSet.has(group.id)) return group;
        const alreadyMember = group.members.includes(subject);
        const members = alreadyMember
          ? group.members
          : [...group.members, subject];
        if (!grantExpires) {
          if (!group.memberExpiries?.[subject])
            return alreadyMember ? group : { ...group, members };
          const nextExpiries = { ...group.memberExpiries };
          delete nextExpiries[subject];
          const { memberExpiries: _old, ...rest } = group;
          void _old;
          return {
            ...rest,
            members,
            ...(Object.keys(nextExpiries).length > 0
              ? { memberExpiries: nextExpiries }
              : {}),
          };
        }
        // Keep existing permanent membership permanent; otherwise set/extend expiry.
        if (alreadyMember && !group.memberExpiries?.[subject]) return group;
        const existingExpiry = group.memberExpiries?.[subject];
        const nextExpiry =
          existingExpiry &&
          Date.parse(existingExpiry) > Date.parse(grantExpires)
            ? existingExpiry
            : grantExpires;
        return {
          ...group,
          members,
          memberExpiries: {
            ...(group.memberExpiries ?? {}),
            [subject]: nextExpiry,
          },
        };
      });
    }
    try {
      await save();
    } catch {
      links = previousLinks;
      grants = previousGrants;
      groups = previousGroups;
      return { ok: false, status: 500, error: "internal_error" };
    }
    const notifiedScopes = new Set(linkScopes(link));
    for (const gid of link.groups) {
      for (const g of listGroupGrants(gid)) notifiedScopes.add(g.scope);
    }
    for (const scope of notifiedScopes) await notifyGrants(subject, scope);
    return {
      ok: true,
      result: {
        grants: link.grants.map(({ scope, rights }) => ({
          scope,
          rights: [...rights],
        })),
        groups: [...link.groups],
        target: resolvedTarget,
      },
    };
  }

  async function removeScope(scope: string): Promise<void> {
    const previousGrants = grants;
    const previousLinks = links;
    const removed = grants.filter((item) => item.scope === scope);
    grants = grants.filter((item) => item.scope !== scope);
    links = links.flatMap((item) => {
      const remaining = item.grants.filter((grant) => grant.scope !== scope);
      if (
        remaining.length === 0 &&
        item.groups.length === 0 &&
        !item.reconnectDevice
      )
        return [];
      return [{ ...item, grants: remaining }];
    });
    try {
      await save();
    } catch (error) {
      grants = previousGrants;
      links = previousLinks;
      throw error;
    }
    for (const item of removed) {
      if (isGroupSubject(item.subject))
        await notifyGroupMembers(item.subject.slice("group:".length), [scope]);
      else await notifyGrants(item.subject, scope);
    }
    await notifyLinks(scope);
  }

  async function revokeDevice(id: string): Promise<boolean> {
    const device = devices.find((item) => item.id === id);
    if (!device) return false;
    const sub = deviceSubject(id);
    const nextDevices = devices.filter((item) => item.id !== id);
    const nextGrants = grants.filter((item) => item.subject !== sub);
    const nextGroups = groups.map((group) => ({
      ...group,
      members: group.members.filter((m) => m !== sub),
    }));
    if (hasAnyAdmin() && !hasAnyAdminIn(nextDevices, nextGrants, nextGroups))
      throw Object.assign(new Error("last_admin"), { status: 409 });
    const previousDevices = devices;
    const previousGrants = grants;
    const previousLinks = links;
    const previousGroups = groups;
    const removed = grants.filter((item) => item.subject === sub);
    devices = nextDevices;
    grants = nextGrants;
    groups = nextGroups;
    links = links.map((item) => ({
      ...item,
      redeemedBy: item.redeemedBy.filter((subject) => subject !== sub),
    }));
    try {
      await save();
    } catch (error) {
      devices = previousDevices;
      grants = previousGrants;
      links = previousLinks;
      groups = previousGroups;
      throw error;
    }
    const groupScopes = previousGroups
      .filter((group) => group.members.includes(sub))
      .flatMap((group) =>
        previousGrants
          .filter((item) => item.subject === groupSubject(group.id))
          .map((item) => item.scope),
      );
    for (const scope of new Set([
      ...removed.map((item) => item.scope),
      ...groupScopes,
    ]))
      await notifyGrants(sub, scope);
    return true;
  }

  async function updateDevice(
    principal: Principal,
    suppliedName: unknown,
  ): Promise<DeviceInfo> {
    const device = deviceForPrincipal(principal);
    if (!device)
      throw Object.assign(new Error("unauthorized"), { status: 401 });
    const updatedDevice: DeviceRecord = {
      ...device,
      name: sanitizeDeviceName(suppliedName),
      lastSeen: new Date().toISOString(),
    };
    devices = devices.map((item) =>
      item.id === device.id ? updatedDevice : item,
    );
    try {
      await save();
    } catch (error) {
      devices = devices.map((item) => (item === updatedDevice ? device : item));
      throw error;
    }
    await notifyDevice(publicInfo(updatedDevice));
    return publicInfo(updatedDevice);
  }

  function rightsValidForRequest(
    value: unknown,
    scope: string,
  ): string[] | undefined {
    const rights = cleanRights(value);
    if (
      !rights ||
      rights.length > 32 ||
      rights.some((right) => right.length > 80 || !isValidRight(scope, right))
    )
      return undefined;
    return rights;
  }

  function errorStatus(error: unknown): number {
    return typeof error === "object" && error && "status" in error
      ? Number((error as { status: unknown }).status)
      : 500;
  }

  function errorMessage(error: unknown, status: number): string {
    return status === 500 ? "internal_error" : String((error as Error).message);
  }

  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    overridePrincipal?: Principal,
  ): Promise<boolean> {
    const resolvePrincipal = async () =>
      overridePrincipal ?? (await principalOf(req));
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const pathname = url.pathname;
    const remote = req.socket.remoteAddress ?? "unknown";

    if (
      pathname.startsWith("/api/auth/") &&
      method !== "GET" &&
      method !== "HEAD" &&
      pathname !== "/api/auth/device"
    ) {
      const principal = await resolvePrincipal();
      if (principal.patId !== undefined) {
        writeJson(res, 403, { error: "forbidden" }, true);
        return true;
      }
    }

    if (pathname === "/api/auth/device" && method === "POST") {
      if (!attemptsAllowed(deviceAttempts, remote, 10)) {
        writeJson(res, 429, { error: "rate_limited" }, true);
        return true;
      }
      const body = await readBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      if (!payload) {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        const created = await createDevice(payload.name);
        writeJson(res, 201, created, true, {
          "Set-Cookie": deviceCookieHeader(req, created.token, cookieSigner),
        });
      } catch {
        writeJson(res, 500, { error: "internal_error" }, true);
      }
      return true;
    }

    if (pathname === "/api/auth/device" && method === "GET") {
      const principal = await resolvePrincipal();
      if (!principal.device) {
        writeJson(res, 401, { error: "unauthorized" }, true);
        return true;
      }
      const sub = deviceSubject(principal.device.id);
      writeJson(
        res,
        200,
        {
          device: principal.device,
          grants: grants
            .filter((item) => item.subject === sub && !isExpired(item.expires))
            .map(({ scope, rights, expires }) => ({
              scope,
              rights,
              ...(expires ? { expires } : {}),
            })),
          superuser: has(principal, "server", "admin"),
        },
        true,
      );
      return true;
    }

    if (pathname === "/api/auth/device" && method === "PATCH") {
      const principal = await resolvePrincipal();
      if (!principal.device) {
        writeJson(res, 401, { error: "unauthorized" }, true);
        return true;
      }
      const body = await readBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      if (!payload || typeof payload.name !== "string") {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        writeJson(
          res,
          200,
          { device: await updateDevice(principal, payload.name) },
          true,
        );
      } catch {
        writeJson(res, 500, { error: "internal_error" }, true);
      }
      return true;
    }

    if (pathname === "/api/auth/device" && method === "DELETE") {
      const principal = await resolvePrincipal();
      const clearCookie = `${DEVICE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${isSecureRequest(req) ? "; Secure" : ""}`;
      if (!principal.device) {
        res
          .writeHead(204, {
            "Cache-Control": "no-store",
            "Set-Cookie": clearCookie,
          })
          .end();
        return true;
      }
      const id = principal.device.id;
      const sub = deviceSubject(id);
      const candidateDevices = devices.filter((d) => d.id !== id);
      const candidateGrants = grants.filter((g) => g.subject !== sub);
      const candidateGroups = groups.map((g) => ({
        ...g,
        members: g.members.filter((m) => m !== sub),
      }));
      if (
        hasAnyAdmin() &&
        !hasAnyAdminIn(candidateDevices, candidateGrants, candidateGroups)
      ) {
        writeJson(res, 409, { error: "last_admin" }, true);
        return true;
      }
      await revokeDevice(id);
      res
        .writeHead(204, {
          "Cache-Control": "no-store",
          "Set-Cookie": clearCookie,
        })
        .end();
      return true;
    }

    if (pathname === "/api/auth/links/preview" && method === "POST") {
      const principal = await resolvePrincipal();
      const body = await readBody(req, LINK_BODY_LIMIT);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      if (attemptsOverLimit(redeemFailures, remote, 5)) {
        writeJson(res, 429, { error: "rate_limited" }, true);
        return true;
      }
      const secret =
        typeof payload?.secret === "string" ? payload.secret : undefined;
      const preview = secret ? previewLink(secret, principal) : undefined;
      if (!preview) {
        if (secret && !attemptsAllowed(redeemFailures, remote, 5)) {
          writeJson(res, 429, { error: "rate_limited" }, true);
          return true;
        }
        writeJson(res, 401, { error: "invalid_link" }, true);
        return true;
      }
      redeemFailures.delete(remote);
      writeJson(res, 200, preview, true);
      return true;
    }

    if (pathname === "/api/auth/links/redeem" && method === "POST") {
      const principal = await resolvePrincipal();
      const body = await readBody(req, LINK_BODY_LIMIT);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      if (attemptsOverLimit(redeemFailures, remote, 5)) {
        writeJson(res, 429, { error: "rate_limited" }, true);
        return true;
      }
      const secret =
        typeof payload?.secret === "string" ? payload.secret : undefined;
      const requestedTarget =
        payload?.target === "device" || payload?.target === "user"
          ? payload.target
          : undefined;
      if (payload?.target !== undefined && requestedTarget === undefined) {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      if (!secret) {
        writeJson(res, 401, { error: "invalid_link" }, true);
        return true;
      }
      let outcome: Awaited<ReturnType<typeof redeem>>;
      try {
        outcome = await redeem(secret, principal, requestedTarget);
      } catch {
        writeJson(res, 500, { error: "persistence_failed" }, true);
        return true;
      }
      if (!outcome.ok) {
        if (
          outcome.error === "invalid_link" &&
          !attemptsAllowed(redeemFailures, remote, 5)
        ) {
          writeJson(res, 429, { error: "rate_limited" }, true);
          return true;
        }
        writeJson(res, outcome.status, { error: outcome.error }, true);
        return true;
      }
      redeemFailures.delete(remote);
      const extraHeaders: Record<string, string> = {};
      if (outcome.result.reconnected && outcome.result.token) {
        extraHeaders["Set-Cookie"] = deviceCookieHeader(
          req,
          outcome.result.token,
          cookieSigner,
        );
      }
      writeJson(res, 200, outcome.result, true, extraHeaders);
      return true;
    }

    const principal = await resolvePrincipal();

    if (pathname === "/api/auth/links" && method === "POST") {
      const body = await readBody(req, LINK_BODY_LIMIT);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      const linkGroups = normalizedLinkGroups(payload?.groups);
      const linkGrants =
        payload && linkGroups
          ? normalizedLinkGrants(payload.grants ?? [], linkGroups.length > 0)
          : undefined;
      if (
        !payload ||
        !linkGroups ||
        !linkGrants ||
        (payload.label !== undefined && typeof payload.label !== "string") ||
        (payload.expiresInMinutes !== undefined &&
          typeof payload.expiresInMinutes !== "number") ||
        (payload.grantDurationMinutes !== undefined &&
          payload.grantDurationMinutes !== null &&
          typeof payload.grantDurationMinutes !== "number") ||
        (payload.maxUses !== undefined &&
          typeof payload.maxUses !== "number") ||
        (payload.target !== undefined && !validLinkTarget(payload.target))
      ) {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        const result = await createLink(principal, linkGrants, {
          ...(typeof payload.label === "string"
            ? { label: payload.label }
            : {}),
          ...(typeof payload.expiresInMinutes === "number"
            ? { expiresInMinutes: payload.expiresInMinutes }
            : {}),
          ...(payload.grantDurationMinutes === null ||
          typeof payload.grantDurationMinutes === "number"
            ? { grantDurationMinutes: payload.grantDurationMinutes }
            : {}),
          ...(typeof payload.maxUses === "number"
            ? { maxUses: payload.maxUses }
            : {}),
          ...(linkGroups.length ? { groups: linkGroups } : {}),
          ...(validLinkTarget(payload.target)
            ? { target: payload.target }
            : {}),
        });
        writeJson(res, 201, result, true);
      } catch (error) {
        const status = errorStatus(error);
        writeJson(res, status, { error: errorMessage(error, status) }, true);
      }
      return true;
    }

    if (pathname === "/api/auth/links" && method === "GET") {
      const scope = url.searchParams.get("scope") ?? undefined;
      writeJson(res, 200, await listLinks(principal, scope), true);
      return true;
    }

    const linkPrefix = "/api/auth/links/";
    if (pathname.startsWith(linkPrefix)) {
      const suffix = pathname.slice(linkPrefix.length);
      const rotating = method === "POST" && suffix.endsWith("/rotate");
      const revokingDevices =
        method === "POST" && suffix.endsWith("/revoke-devices");
      const rawId = rotating
        ? suffix.slice(0, -"/rotate".length)
        : revokingDevices
          ? suffix.slice(0, -"/revoke-devices".length)
          : suffix;
      let id = "";
      try {
        id = decodeURIComponent(rawId);
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (!id || id.includes("/")) {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (method === "PATCH") {
        const body = await readBody(req, LINK_BODY_LIMIT);
        if (body === "aborted") return true;
        if (body === "too_large") {
          writeJson(res, 413, { error: "body_too_large" }, true);
          return true;
        }
        const payload = parseObject(body);
        const linkGroups =
          payload?.groups === undefined
            ? undefined
            : normalizedLinkGroups(payload.groups);
        const linkGrants =
          payload?.grants === undefined
            ? undefined
            : normalizedLinkGrants(
                payload.grants,
                (linkGroups?.length ?? 0) > 0 ||
                  (linkGroups === undefined &&
                    (links.find((item) => item.id === id)?.groups.length ?? 0) >
                      0),
              );
        if (
          !payload ||
          (payload.label === undefined &&
            payload.grants === undefined &&
            payload.groups === undefined &&
            payload.target === undefined &&
            payload.disabled === undefined) ||
          (payload.label !== undefined && typeof payload.label !== "string") ||
          (payload.grants !== undefined && !linkGrants) ||
          (payload.groups !== undefined && !linkGroups) ||
          (payload.target !== undefined && !validLinkTarget(payload.target)) ||
          (payload.disabled !== undefined &&
            typeof payload.disabled !== "boolean")
        ) {
          writeJson(res, 400, { error: "invalid_request" }, true);
          return true;
        }
        try {
          const link = await updateLink(principal, id, {
            ...(typeof payload.label === "string"
              ? { label: payload.label }
              : {}),
            ...(linkGrants !== undefined ? { grants: linkGrants } : {}),
            ...(linkGroups !== undefined ? { groups: linkGroups } : {}),
            ...(validLinkTarget(payload.target)
              ? { target: payload.target }
              : {}),
            ...(typeof payload.disabled === "boolean"
              ? { disabled: payload.disabled }
              : {}),
          });
          if (!link) {
            writeJson(res, 404, { error: "not_found" }, true);
            return true;
          }
          if (payload.disabled === true && payload.revokeDevices === true) {
            await revokeLinkDevices(principal, id);
          }
          writeJson(res, 200, { link }, true);
        } catch (error) {
          const status = errorStatus(error);
          writeJson(res, status, { error: errorMessage(error, status) }, true);
        }
        return true;
      }
      if (revokingDevices) {
        try {
          const result = await revokeLinkDevices(principal, id);
          if (!result) {
            writeJson(res, 404, { error: "not_found" }, true);
            return true;
          }
          writeJson(res, 200, result, true);
        } catch {
          writeJson(res, 403, { error: "forbidden" }, true);
        }
        return true;
      }
      if (rotating) {
        try {
          const result = await rotateLink(principal, id);
          if (!result) {
            writeJson(res, 404, { error: "not_found" }, true);
            return true;
          }
          writeJson(res, 200, result, true);
        } catch {
          writeJson(res, 403, { error: "forbidden" }, true);
        }
        return true;
      }
      if (method !== "DELETE") return false;
      try {
        if (url.searchParams.get("revokeDevices") === "1") {
          await revokeLinkDevices(principal, id);
        }
        if (!(await revokeLink(principal, id))) {
          writeJson(res, 404, { error: "not_found" }, true);
          return true;
        }
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
      } catch {
        writeJson(res, 403, { error: "forbidden" }, true);
      }
      return true;
    }

    if (pathname === "/api/auth/grants" && method === "GET") {
      const scope = url.searchParams.get("scope") ?? "";
      if (!requireManage(principal, scope)) {
        writeJson(res, 403, { error: "forbidden" }, true);
        return true;
      }
      writeJson(res, 200, grantInfo(principal, scope), true);
      return true;
    }

    if (pathname === "/api/auth/groups" && method === "GET") {
      if (!isSuperuser(principal)) {
        writeJson(res, 403, { error: "forbidden" }, true);
        return true;
      }
      writeJson(res, 200, listGroups(principal), true);
      return true;
    }

    if (pathname === "/api/auth/groups" && method === "POST") {
      if (!isSuperuser(principal)) {
        writeJson(res, 403, { error: "forbidden" }, true);
        return true;
      }
      const body = await readBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      if (!payload || typeof payload.name !== "string") {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        writeJson(res, 201, await createGroup(principal, payload.name), true);
      } catch (error) {
        const status = errorStatus(error);
        writeJson(res, status, { error: errorMessage(error, status) }, true);
      }
      return true;
    }

    const groupPrefix = "/api/auth/groups/";
    if (pathname.startsWith(groupPrefix)) {
      const suffix = pathname.slice(groupPrefix.length);
      if (suffix.endsWith("/grants") && method === "PATCH") {
        let id = "";
        try {
          id = decodeURIComponent(suffix.slice(0, -"/grants".length));
        } catch {
          writeJson(res, 404, { error: "not_found" }, true);
          return true;
        }
        const body = await readBody(req);
        if (body === "aborted") return true;
        if (body === "too_large") {
          writeJson(res, 413, { error: "body_too_large" }, true);
          return true;
        }
        const payload = parseObject(body);
        const scope = payload?.scope;
        const add =
          payload?.add === undefined
            ? []
            : typeof scope === "string"
              ? rightsValidForRequest(payload.add, scope)
              : undefined;
        const remove =
          payload?.remove === undefined
            ? []
            : typeof scope === "string"
              ? rightsValidForRequest(payload.remove, scope)
              : undefined;
        if (
          !payload ||
          typeof scope !== "string" ||
          (payload.add === undefined && payload.remove === undefined) ||
          !add ||
          !remove
        ) {
          writeJson(res, 400, { error: "invalid_request" }, true);
          return true;
        }
        try {
          await editSubjectGrant(principal, groupSubject(id), scope, {
            add,
            remove,
          });
          res.writeHead(204, { "Cache-Control": "no-store" }).end();
        } catch (error) {
          const status = errorStatus(error);
          writeJson(res, status, { error: errorMessage(error, status) }, true);
        }
        return true;
      }
      let id = "";
      try {
        id = decodeURIComponent(suffix);
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (!id || id.includes("/")) {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (method === "PATCH") {
        const body = await readBody(req);
        if (body === "aborted") return true;
        if (body === "too_large") {
          writeJson(res, 413, { error: "body_too_large" }, true);
          return true;
        }
        const payload = parseObject(body);
        if (
          !payload ||
          (payload.name === undefined &&
            payload.addMembers === undefined &&
            payload.removeMembers === undefined) ||
          (payload.name !== undefined && typeof payload.name !== "string") ||
          (payload.addMembers !== undefined &&
            (!Array.isArray(payload.addMembers) ||
              !payload.addMembers.every((m) => typeof m === "string"))) ||
          (payload.removeMembers !== undefined &&
            (!Array.isArray(payload.removeMembers) ||
              !payload.removeMembers.every((m) => typeof m === "string")))
        ) {
          writeJson(res, 400, { error: "invalid_request" }, true);
          return true;
        }
        try {
          const updated = await updateGroup(principal, id, {
            ...(typeof payload.name === "string" ? { name: payload.name } : {}),
            ...(Array.isArray(payload.addMembers)
              ? { addMembers: payload.addMembers as string[] }
              : {}),
            ...(Array.isArray(payload.removeMembers)
              ? { removeMembers: payload.removeMembers as string[] }
              : {}),
          });
          if (!updated) {
            writeJson(res, 404, { error: "not_found" }, true);
            return true;
          }
          writeJson(res, 200, updated, true);
        } catch (error) {
          const status = errorStatus(error);
          writeJson(res, status, { error: errorMessage(error, status) }, true);
        }
        return true;
      }
      if (method === "DELETE") {
        try {
          if (!(await deleteGroup(principal, id))) {
            writeJson(res, 404, { error: "not_found" }, true);
            return true;
          }
          res.writeHead(204, { "Cache-Control": "no-store" }).end();
        } catch (error) {
          const status = errorStatus(error);
          writeJson(res, status, { error: errorMessage(error, status) }, true);
        }
        return true;
      }
      return false;
    }

    if (pathname === "/api/auth/devices" && method === "GET") {
      writeJson(
        res,
        200,
        listVisibleDevices(
          principal,
          options.visibleDeviceIds?.(principal) ?? [],
        ),
        true,
      );
      return true;
    }

    const devicePrefix = "/api/auth/devices/";
    if (
      pathname.startsWith(devicePrefix) &&
      pathname.endsWith("/grants") &&
      method === "PATCH"
    ) {
      let id = "";
      try {
        id = decodeURIComponent(
          pathname.slice(devicePrefix.length, -"/grants".length),
        );
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      const body = await readBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      const scope = payload?.scope;
      const add =
        payload?.add === undefined
          ? []
          : typeof scope === "string"
            ? rightsValidForRequest(payload.add, scope)
            : undefined;
      const remove =
        payload?.remove === undefined
          ? []
          : typeof scope === "string"
            ? rightsValidForRequest(payload.remove, scope)
            : undefined;
      if (
        !payload ||
        typeof scope !== "string" ||
        (payload.add === undefined && payload.remove === undefined) ||
        !add ||
        !remove
      ) {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        await editGrant(principal, id, scope, { add, remove });
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
      } catch (error) {
        const status = errorStatus(error);
        writeJson(res, status, { error: errorMessage(error, status) }, true);
      }
      return true;
    }

    if (
      pathname.startsWith(devicePrefix) &&
      pathname.endsWith("/make-permanent") &&
      method === "POST"
    ) {
      let id = "";
      try {
        id = decodeURIComponent(
          pathname.slice(devicePrefix.length, -"/make-permanent".length),
        );
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (!id || id.includes("/")) {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      try {
        if (!(await makeDeviceGrantsPermanent(principal, id))) {
          writeJson(res, 404, { error: "not_found" }, true);
          return true;
        }
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
      } catch (error) {
        const status = errorStatus(error);
        writeJson(res, status, { error: errorMessage(error, status) }, true);
      }
      return true;
    }

    if (
      pathname.startsWith(devicePrefix) &&
      pathname.endsWith("/reconnect") &&
      method === "POST"
    ) {
      let id = "";
      try {
        id = decodeURIComponent(
          pathname.slice(devicePrefix.length, -"/reconnect".length),
        );
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (!id || id.includes("/")) {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      try {
        const created = await createReconnectLink(principal, id);
        if (!created) {
          writeJson(res, 404, { error: "not_found" }, true);
          return true;
        }
        writeJson(res, 201, created, true);
      } catch (error) {
        const status = errorStatus(error);
        writeJson(res, status, { error: errorMessage(error, status) }, true);
      }
      return true;
    }

    if (pathname.startsWith(devicePrefix) && method === "PATCH") {
      let id = "";
      try {
        id = decodeURIComponent(pathname.slice(devicePrefix.length));
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (!id || id.includes("/")) {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      const body = await readBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      if (!payload || typeof payload.label !== "string") {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        const updated = await setDeviceLabel(principal, id, payload.label);
        if (!updated) {
          writeJson(res, 404, { error: "not_found" }, true);
          return true;
        }
        writeJson(res, 200, { device: updated }, true);
      } catch (error) {
        const status = errorStatus(error);
        writeJson(res, status, { error: errorMessage(error, status) }, true);
      }
      return true;
    }

    if (pathname.startsWith(devicePrefix) && method === "DELETE") {
      if (!isSuperuser(principal)) {
        writeJson(res, 403, { error: "forbidden" }, true);
        return true;
      }
      let id = "";
      try {
        id = decodeURIComponent(pathname.slice(devicePrefix.length));
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (!id || id.includes("/")) {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      try {
        if (!(await revokeDevice(id))) {
          writeJson(res, 404, { error: "not_found" }, true);
          return true;
        }
        res.writeHead(204, { "Cache-Control": "no-store" }).end();
      } catch (error) {
        const status = errorStatus(error);
        writeJson(res, status, { error: errorMessage(error, status) }, true);
      }
      return true;
    }
    return false;
  }

  async function removeSubjectInternal(subject: string): Promise<boolean> {
    const nextGrants = grants.filter((item) => item.subject !== subject);
    const nextGroups = groups.map((group) => ({
      ...group,
      members: group.members.filter((m) => m !== subject),
    }));
    if (!hasAnyAdminIn(devices, nextGrants, nextGroups))
      throw Object.assign(new Error("last_admin"), { status: 409 });
    const previousGrants = grants;
    const previousGroups = groups;
    grants = nextGrants;
    groups = nextGroups;
    try {
      await save();
    } catch (error) {
      grants = previousGrants;
      groups = previousGroups;
      throw error;
    }
    const removedScopes = new Set([
      ...previousGrants
        .filter((item) => item.subject === subject)
        .map((item) => item.scope),
      ...previousGroups
        .filter((group) => group.members.includes(subject))
        .flatMap((group) =>
          previousGrants
            .filter((item) => item.subject === groupSubject(group.id))
            .map((item) => item.scope),
        ),
    ]);
    for (const scope of removedScopes) await notifyGrants(subject, scope);
    return true;
  }

  return {
    cookieSigner,
    flush() {
      return saveQueue;
    },
    createDevice,
    getDevice(id) {
      const device = devices.find((item) => item.id === id);
      return device ? publicInfo(device) : undefined;
    },
    listDevices() {
      return devices.map(publicInfo);
    },
    setDeviceLabel,
    createReconnectLink,
    revokeDevice,
    principalOf,
    principalOfToken,
    has,
    hasAnyAdmin,
    seedAdmins,
    rightsForDevice,
    effectiveRightsForDevice,
    rightsForSubject,
    listSubjectGrants(subject) {
      const byScope = new Map<string, Set<string>>();
      for (const grant of grants) {
        if (grant.subject !== subject || isExpired(grant.expires)) continue;
        const set = byScope.get(grant.scope) ?? new Set<string>();
        for (const right of grant.rights) set.add(right);
        byScope.set(grant.scope, set);
      }
      return [...byScope.entries()].map(([scope, rights]) => ({
        scope,
        rights: [...rights],
      }));
    },
    listSubjectsWithGrants(prefix) {
      const result = new Set<string>();
      for (const grant of grants) {
        if (isExpired(grant.expires)) continue;
        if (!prefix || grant.subject.startsWith(prefix))
          result.add(grant.subject);
      }
      return [...result];
    },
    hasSubjectInAnyGroup(subject) {
      return groups.some((group) => group.members.includes(subject));
    },
    allowsLocalSignupForSecret,
    redeemLink: redeem,
    async removeSubject(principal, subject) {
      if (!isSuperuser(principal))
        throw Object.assign(new Error("forbidden"), { status: 403 });
      return removeSubjectInternal(subject);
    },
    async removeSubjectAsSystem(subject) {
      return removeSubjectInternal(subject);
    },
    grant,
    grantSubject,
    editGrant,
    editSubjectGrant,
    listVisibleDevices,
    listGrants(principal, scope) {
      if (!requireManage(principal, scope))
        throw Object.assign(new Error("forbidden"), { status: 403 });
      return grantInfo(principal, scope);
    },
    listGroups,
    createGroup,
    updateGroup,
    deleteGroup,
    createLink,
    createSystemLink,
    listLinks,
    updateLink,
    rotateLink,
    revokeLink,
    revokeLinkDevices,
    makeDeviceGrantsPermanent,
    removeScope,
    scopesOf(deviceId, prefix) {
      const device = devices.find((item) => item.id === deviceId);
      if (!device) return [];
      const subjects = new Set(subjectsOf({ device: publicInfo(device) }));
      return [
        ...new Set(
          grants
            .filter(
              (item) =>
                subjects.has(item.subject) &&
                item.scope.startsWith(prefix) &&
                !isExpired(item.expires),
            )
            .map((item) => item.scope),
        ),
      ];
    },
    async handle(req, res, overridePrincipal) {
      return handle(req, res, overridePrincipal);
    },
  };
}
