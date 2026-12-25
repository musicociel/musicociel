import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MAX_LINK_GRANTS, type DeviceInfo, type Principal } from "./index.js";

interface DeviceRecord extends DeviceInfo {
  hash: string;
}

export interface GrantRecord {
  id: string;
  device: string;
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
  secret: string;
  created: string;
  createdBy: string;
  expires?: string;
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
};

export type ListedAccessLink = Omit<
  AccessLink,
  "secret" | "redeemedBy" | "grants"
> & {
  grants: PublicLinkGrant[];
  secret?: string;
  manageable: boolean;
};

export interface GrantInfo {
  scope: string;
  device: Pick<DeviceInfo, "id" | "name">;
  rights: string[];
  links: string[];
  protected: boolean;
}

export interface VisibleDevice {
  device: DeviceInfo;
  grants: GrantInfo[];
}

export interface VisibleDevices {
  scopes: string[];
  devices: VisibleDevice[];
}

export interface ManageRight {
  scope: string;
  right: string;
}

export interface CreateLinkOptions {
  label?: string;
  expiresInMinutes?: number;
  maxUses?: number;
}

export interface DeviceAuth {
  createDevice(name?: unknown): Promise<{ token: string; device: DeviceInfo }>;
  getDevice(id: string): DeviceInfo | undefined;
  listDevices(): DeviceInfo[];
  revokeDevice(id: string): Promise<boolean>;
  principalOf(
    req: IncomingMessage,
    tokenFromQuery?: string,
  ): Promise<Principal>;
  principalOfToken(token: string | undefined): Promise<Principal>;
  has(principal: Principal, scope: string, right: string): boolean;
  rightsForDevice(deviceId: string, scope: string): Set<string>;
  effectiveRightsForDevice(deviceId: string, scope: string): Set<string>;
  grant(
    deviceId: string,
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
  listGrants(principal: Principal, scope: string): GrantInfo[];
  listVisibleDevices(
    principal: Principal,
    additionalDeviceIds?: readonly string[],
  ): VisibleDevices;
  createLink(
    principal: Principal,
    grants: LinkGrant[],
    options?: CreateLinkOptions,
  ): Promise<{ link: ManagedAccessLink; secret: string }>;
  listLinks(principal: Principal, scope?: string): Promise<ListedAccessLink[]>;
  updateLink(
    principal: Principal,
    id: string,
    update: { label?: string; grants?: LinkGrant[] },
  ): Promise<ManagedAccessLink | undefined>;
  rotateLink(
    principal: Principal,
    id: string,
  ): Promise<{ link: ManagedAccessLink; secret: string } | undefined>;
  revokeLink(principal: Principal, id: string): Promise<boolean>;
  removeScope(scope: string): Promise<void>;
  scopesOf(deviceId: string, prefix: string): string[];
  flush(): Promise<void>;
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
}

export interface AuthOptions {
  dataDir: string;
  manageRightFor: (scope: string) => ManageRight;
  isProtected?: (scope: string, deviceId: string) => boolean;
  isValidRight?: (scope: string, right: string) => boolean;
  visibleDeviceIds?: (principal: Principal) => readonly string[];
  expandRights?: (
    scope: string,
    direct: ReadonlySet<string>,
    directIn: (scope: string) => ReadonlySet<string>,
  ) => Set<string>;
  onDeviceChanged?: (device: DeviceInfo) => void | Promise<void>;
  onGrantsChanged?: (deviceId: string, scope: string) => void | Promise<void>;
  onLinksChanged?: (scope: string) => void | Promise<void>;
}

const WINDOW_MS = 60_000;
const BODY_LIMIT = 1024;
const LINK_BODY_LIMIT = 8 * 1024;

export function sanitizeDeviceName(value: unknown): string {
  if (typeof value !== "string") return "Guest";
  const cleaned = value.replace(/\p{C}/gu, "").trim();
  return Array.from(cleaned).slice(0, 60).join("") || "Guest";
}

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.startsWith("::ffff:") ? address.slice(7) : address;
  return (
    normalized === "::1" ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.") ||
    (isIP(normalized) === 6 && normalized === "::1")
  );
}

function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  try {
    const hostname = new URL(`http://${host}`).hostname.toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]" ||
      hostname === "::1"
    );
  } catch {
    return false;
  }
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomId(): string {
  return randomBytes(8).toString("hex");
}

function bearer(
  req: IncomingMessage,
  tokenFromQuery?: string,
): string | undefined {
  const authorization = req.headers.authorization;
  return authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : tokenFromQuery;
}

function validDevice(value: unknown): value is DeviceRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<DeviceRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    typeof record.hash === "string" &&
    typeof record.created === "string" &&
    typeof record.lastSeen === "string"
  );
}

function validGrant(value: unknown): value is GrantRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<GrantRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.device === "string" &&
    typeof record.scope === "string" &&
    Array.isArray(record.rights) &&
    record.rights.every((right) => typeof right === "string") &&
    (record.grantedBy === undefined || typeof record.grantedBy === "string") &&
    typeof record.created === "string" &&
    (record.link === undefined || typeof record.link === "string") &&
    (record.expires === undefined || typeof record.expires === "string")
  );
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
    grants.length >= 1 &&
    grants.length <= MAX_LINK_GRANTS &&
    grants.every(validLinkGrant) &&
    new Set(scopes).size === scopes.length &&
    typeof record.secret === "string" &&
    typeof record.created === "string" &&
    typeof record.createdBy === "string" &&
    typeof record.uses === "number" &&
    (record.maxUses === undefined ||
      (Number.isInteger(record.maxUses) && record.maxUses > 0)) &&
    (record.expires === undefined || typeof record.expires === "string") &&
    typeof record.revoked === "boolean" &&
    Array.isArray(record.redeemedBy) &&
    record.redeemedBy.every((device) => typeof device === "string")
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
  return value.filter(validLink);
}

function writeJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  noStore = false,
): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...(noStore ? { "Cache-Control": "no-store" } : {}),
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

function isExpired(expires: string | undefined): boolean {
  return expires !== undefined && Date.parse(expires) <= Date.now();
}

export async function createDeviceAuth(
  options: AuthOptions,
): Promise<DeviceAuth> {
  const authDir = join(options.dataDir, "auth");
  const paths = {
    devices: join(authDir, "devices.json"),
    grants: join(authDir, "grants.json"),
    links: join(authDir, "links.json"),
  };
  await mkdir(authDir, { recursive: true, mode: 0o700 });
  const [initialDevices, storedGrants, storedLinks] = await Promise.all([
    loadArray(paths.devices, validDevice),
    loadArray(paths.grants, validGrant),
    loadLinks(paths.links),
  ]);
  let devices = initialDevices;
  const isValidRight = (scope: string, right: string) =>
    options.isValidRight?.(scope, right) ?? true;
  let grants = storedGrants
    .map((grant) => ({
      ...grant,
      grantedBy: grant.grantedBy || "localhost",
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
    }))
    .filter((link) => link.grants.length > 0);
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
        const persistedGrants = currentGrants.filter(
          (item) => !isExpired(item.expires),
        );
        const referencedLinks = new Set(
          persistedGrants.flatMap((item) => (item.link ? [item.link] : [])),
        );
        const persistedLinks = currentLinks.filter(
          (item) => !isExpired(item.expires) || referencedLinks.has(item.id),
        );
        await atomicWrite(paths.devices, currentDevices);
        // Persist a use before its grant so interruption can waste a use, never rights.
        await atomicWrite(paths.links, persistedLinks);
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
      name: device.name,
      created: device.created,
      lastSeen: device.lastSeen,
    };
  }

  function rightsForDevice(deviceId: string, scope: string): Set<string> {
    const result = new Set<string>();
    for (const grant of grants) {
      if (
        grant.device === deviceId &&
        grant.scope === scope &&
        !isExpired(grant.expires)
      )
        for (const right of grant.rights) result.add(right);
    }
    return result;
  }

  function effectiveRightsForDevice(
    deviceId: string,
    scope: string,
  ): Set<string> {
    const direct = rightsForDevice(deviceId, scope);
    return (
      options.expandRights?.(scope, direct, (requestedScope) =>
        rightsForDevice(deviceId, requestedScope),
      ) ?? direct
    );
  }

  function deviceForPrincipal(principal: Principal): DeviceRecord | undefined {
    const id =
      principal.kind === "device"
        ? principal.device.id
        : principal.kind === "localhost"
          ? principal.device?.id
          : undefined;
    return id ? devices.find((device) => device.id === id) : undefined;
  }

  function grantorForPrincipal(principal: Principal): string {
    return principal.kind === "device" ? principal.device.id : "localhost";
  }

  function isSuperuser(principal: Principal): boolean {
    if (principal.kind === "localhost") return true;
    const device =
      principal.kind === "device" ? deviceForPrincipal(principal) : undefined;
    return (
      device !== undefined && rightsForDevice(device.id, "server").has("admin")
    );
  }

  function has(principal: Principal, scope: string, right: string): boolean {
    if (isSuperuser(principal)) return true;
    const device = deviceForPrincipal(principal);
    return device
      ? effectiveRightsForDevice(device.id, scope).has(right)
      : false;
  }

  async function notifyGrants(deviceId: string, scope: string): Promise<void> {
    try {
      await options.onGrantsChanged?.(deviceId, scope);
    } catch {
      // Persistence is authoritative; live refresh can be retried on reconnect.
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
    const now = new Date().toISOString();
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
    if (!token) return { kind: "anonymous" };
    const tokenHash = hash(token);
    const device = devices.find((item) => item.hash === tokenHash);
    if (!device) return { kind: "anonymous" };
    const now = Date.now();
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
      return { kind: "device", device: publicInfo(updatedDevice) };
    }
    return { kind: "device", device: publicInfo(device) };
  }

  async function principalOf(
    req: IncomingMessage,
    tokenFromQuery?: string,
  ): Promise<Principal> {
    const principal = await principalOfToken(bearer(req, tokenFromQuery));
    if (
      isLoopback(req.socket.remoteAddress) &&
      isLoopbackHost(req.headers.host)
    )
      return {
        kind: "localhost",
        ...(principal.kind === "device" ? { device: principal.device } : {}),
      };
    return principal;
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
        device: deviceId,
        scope,
        rights: [...new Set(rights)],
        grantedBy: grantOptions.link
          ? (linkGrant?.grantedBy ?? link?.createdBy ?? "localhost")
          : (grantOptions.grantedBy ?? "localhost"),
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
    await notifyGrants(deviceId, scope);
  }

  function canGrant(
    principal: Principal,
    scope: string,
    rights: string[],
  ): boolean {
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
    const actorId = deviceForPrincipal(principal)?.id;
    if (!actorId || actorId === deviceId) return false;
    if (options.isProtected?.(scope, deviceId)) return true;
    const manageRight = options.manageRightFor(scope);
    return grants.some(
      (item) =>
        item.device === actorId &&
        item.scope === scope &&
        item.rights.includes(manageRight.right) &&
        item.grantedBy === deviceId &&
        !isExpired(item.expires),
    );
  }

  function grantInfo(principal: Principal, scope: string): GrantInfo[] {
    const deviceIds = new Set(
      grants
        .filter((item) => item.scope === scope && !isExpired(item.expires))
        .map((item) => item.device),
    );
    return [...deviceIds].flatMap((deviceId) => {
      const device = devices.find((item) => item.id === deviceId);
      if (!device) return [];
      const matching = grants.filter(
        (item) =>
          item.device === deviceId &&
          item.scope === scope &&
          !isExpired(item.expires),
      );
      return [
        {
          scope,
          device: { id: device.id, name: device.name },
          rights: [...rightsForDevice(deviceId, scope)],
          links: [
            ...new Set(
              matching.flatMap((item) => (item.link ? [item.link] : [])),
            ),
          ],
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
          (grant) => !isExpired(grant.expires) && scopes.includes(grant.scope),
        )
        .map((grant) => grant.device),
    );
    for (const id of additionalDeviceIds)
      if (devices.some((device) => device.id === id)) deviceIds.add(id);
    if (isSuperuser(principal))
      for (const device of devices) deviceIds.add(device.id);
    return {
      scopes,
      devices: [...deviceIds].flatMap((id) => {
        const device = devices.find((item) => item.id === id);
        if (!device) return [];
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
                  device: { id: device.id, name: device.name },
                  rights: [],
                  links: [],
                  protected: false,
                }
              );
            }),
          },
        ];
      }),
    };
  }

  async function editGrant(
    principal: Principal,
    deviceId: string,
    scope: string,
    edit: { add?: string[]; remove?: string[] },
  ): Promise<void> {
    if (!requireManage(principal, scope))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    if (!devices.some((device) => device.id === deviceId))
      throw Object.assign(new Error("not_found"), { status: 404 });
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
        item.device === deviceId &&
        item.scope === scope &&
        !isExpired(item.expires),
    );
    const manageRight = options.manageRightFor(scope);
    if (
      remove.includes(manageRight.right) &&
      isProtectedFrom(principal, scope, deviceId)
    )
      throw Object.assign(new Error("protected_admin"), { status: 403 });
    const ownDevice = deviceForPrincipal(principal);
    if (
      ownDevice?.id === deviceId &&
      has(principal, manageRight.scope, manageRight.right) &&
      remove.includes(manageRight.right)
    )
      throw Object.assign(new Error("self_lockout"), { status: 409 });
    const previous = grants;
    grants = grants.filter(
      (item) => !(item.device === deviceId && item.scope === scope),
    );
    const removed = new Set(remove);
    const created = new Date().toISOString();
    for (const previousGrant of previousMatching) {
      const remaining = previousGrant.rights.filter(
        (right) => !removed.has(right),
      );
      if (remaining.length)
        grants.push({ ...previousGrant, rights: remaining });
    }
    const previousRights = new Set(
      previousMatching.flatMap((item) => item.rights),
    );
    const directRights = add.filter((right) => !previousRights.has(right));
    if (directRights.length)
      grants.push({
        id: randomId(),
        device: deviceId,
        scope,
        rights: directRights,
        grantedBy:
          principal.kind === "localhost"
            ? "localhost"
            : (ownDevice?.id ?? "localhost"),
        created,
      });
    try {
      await save();
    } catch (error) {
      grants = previous;
      throw error;
    }
    await notifyGrants(deviceId, scope);
  }

  function normalizedLinkGrants(value: unknown): LinkGrant[] | undefined {
    if (
      !Array.isArray(value) ||
      value.length < 1 ||
      value.length > MAX_LINK_GRANTS
    )
      return undefined;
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

  function linkScopes(link: AccessLink): string[] {
    return link.grants.map(({ scope }) => scope);
  }

  function canManageGrants(
    principal: Principal,
    linkGrants: readonly LinkGrant[],
  ): boolean {
    return linkGrants.every(
      ({ scope, rights }) =>
        requireManage(principal, scope) && canGrant(principal, scope, rights),
    );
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
    };
  }

  async function notifyLinkScopes(scopes: Iterable<string>): Promise<void> {
    for (const scope of new Set(scopes)) await notifyLinks(scope);
  }

  async function createLink(
    principal: Principal,
    linkGrants: LinkGrant[],
    linkOptions: CreateLinkOptions = {},
  ): Promise<{ link: ManagedAccessLink; secret: string }> {
    const normalized = normalizedLinkGrants(linkGrants);
    if (!normalized)
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    if (!canManageGrants(principal, normalized))
      throw Object.assign(new Error("rights_subset"), { status: 403 });
    const expiresInMinutes = linkOptions.expiresInMinutes;
    const maxUses = linkOptions.maxUses;
    if (
      (expiresInMinutes !== undefined &&
        (!Number.isFinite(expiresInMinutes) || expiresInMinutes <= 0)) ||
      (maxUses !== undefined && (!Number.isInteger(maxUses) || maxUses < 1))
    )
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    const secret = randomBytes(32).toString("base64url");
    const createdAt = Date.now();
    const cleanLabel = linkOptions.label
      ? sanitizeDeviceName(linkOptions.label)
      : "Access link";
    const device = deviceForPrincipal(principal);
    const link: AccessLink = {
      id: randomId(),
      label: cleanLabel,
      grants: normalized.map((grant) => ({
        ...grant,
        grantedBy: grantorForPrincipal(principal),
      })),
      secret,
      created: new Date(createdAt).toISOString(),
      createdBy: device?.id ?? "localhost",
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

  async function listLinks(
    principal: Principal,
    scope?: string,
  ): Promise<ListedAccessLink[]> {
    return links
      .filter(
        (link) =>
          (scope === undefined ||
            link.grants.some((grant) => grant.scope === scope)) &&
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
        const manageable = canManageGrants(principal, link.grants);
        return {
          ...listed,
          grants: link.grants.map(({ scope: grantScope, rights }) => ({
            scope: grantScope,
            rights: [...rights],
          })),
          ...(manageable ? { secret } : {}),
          manageable,
        };
      });
  }

  async function updateLink(
    principal: Principal,
    id: string,
    update: { label?: string; grants?: LinkGrant[] },
  ): Promise<ManagedAccessLink | undefined> {
    const link = links.find((item) => item.id === id && !item.revoked);
    if (!link) return undefined;
    if (!canManageGrants(principal, link.grants))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    if (update.grants !== undefined && isExpired(link.expires))
      throw Object.assign(new Error("link_expired"), { status: 409 });
    const nextGrants =
      update.grants === undefined
        ? link.grants
        : normalizedLinkGrants(update.grants);
    if (!nextGrants)
      throw Object.assign(new Error("invalid_link"), { status: 400 });
    if (!canManageGrants(principal, nextGrants))
      throw Object.assign(new Error("rights_subset"), { status: 403 });
    const grantor = grantorForPrincipal(principal);
    const grants = nextGrants.map((grant) => {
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
    const updated = {
      ...link,
      ...(update.label !== undefined
        ? { label: sanitizeDeviceName(update.label) }
        : {}),
      grants,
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
    if (!canManageGrants(principal, link.grants))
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
    if (!canManageGrants(principal, link.grants))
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

  async function redeem(
    secret: string,
    deviceId: string,
  ): Promise<{ grants: LinkGrant[]; alreadyRedeemed?: true } | undefined> {
    if (!devices.some((device) => device.id === deviceId)) return undefined;
    const link = links.find((item) => item.secret === secret);
    if (!link || link.revoked || isExpired(link.expires)) return undefined;
    if (link.redeemedBy.includes(deviceId)) {
      const currentGrants = new Map<string, Set<string>>();
      for (const grant of grants) {
        if (
          grant.link !== link.id ||
          grant.device !== deviceId ||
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
      return {
        grants: [...currentGrants]
          .sort(([a], [b]) => order(a) - order(b))
          .map(([scope, rights]) => ({
            scope,
            rights: [...rights],
          })),
        alreadyRedeemed: true,
      };
    }
    if (link.maxUses !== undefined && link.uses >= link.maxUses)
      return undefined;
    const previousLinks = links;
    const previousGrants = grants;
    links = links.map((item) =>
      item.id === link.id
        ? {
            ...item,
            uses: item.uses + 1,
            redeemedBy: [...item.redeemedBy, deviceId],
          }
        : item,
    );
    grants = [
      ...grants,
      ...link.grants.map(({ scope, rights, grantedBy }) => ({
        id: randomId(),
        device: deviceId,
        scope,
        rights: [...rights],
        grantedBy: grantedBy ?? link.createdBy,
        link: link.id,
        created: new Date().toISOString(),
      })),
    ];
    try {
      await save();
    } catch {
      links = previousLinks;
      grants = previousGrants;
      throw new Error("Could not persist access");
    }
    for (const scope of linkScopes(link)) await notifyGrants(deviceId, scope);
    return {
      grants: link.grants.map(({ scope, rights }) => ({
        scope,
        rights: [...rights],
      })),
    };
  }

  async function removeScope(scope: string): Promise<void> {
    const previousGrants = grants;
    const previousLinks = links;
    const removed = grants.filter((item) => item.scope === scope);
    grants = grants.filter((item) => item.scope !== scope);
    links = links.flatMap((item) => {
      const remaining = item.grants.filter((grant) => grant.scope !== scope);
      return remaining.length ? [{ ...item, grants: remaining }] : [];
    });
    try {
      await save();
    } catch (error) {
      grants = previousGrants;
      links = previousLinks;
      throw error;
    }
    for (const deviceId of new Set(removed.map((item) => item.device)))
      await notifyGrants(deviceId, scope);
    await notifyLinks(scope);
  }

  async function revokeDevice(id: string): Promise<boolean> {
    const device = devices.find((item) => item.id === id);
    if (!device) return false;
    const previousDevices = devices;
    const previousGrants = grants;
    const previousLinks = links;
    const removed = grants.filter((item) => item.device === id);
    devices = devices.filter((item) => item.id !== id);
    grants = grants.filter((item) => item.device !== id);
    links = links.map((item) => ({
      ...item,
      redeemedBy: item.redeemedBy.filter((deviceId) => deviceId !== id),
    }));
    try {
      await save();
    } catch (error) {
      devices = previousDevices;
      grants = previousGrants;
      links = previousLinks;
      throw error;
    }
    for (const scope of new Set(removed.map((item) => item.scope)))
      await notifyGrants(id, scope);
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

  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const pathname = url.pathname;
    const remote = req.socket.remoteAddress ?? "unknown";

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
        writeJson(res, 201, await createDevice(payload.name), true);
      } catch {
        writeJson(res, 500, { error: "internal_error" }, true);
      }
      return true;
    }

    if (pathname === "/api/auth/device" && method === "GET") {
      const principal = await principalOfToken(bearer(req));
      if (principal.kind !== "device") {
        writeJson(res, 401, { error: "unauthorized" }, true);
        return true;
      }
      writeJson(
        res,
        200,
        {
          device: principal.device,
          grants: grants
            .filter(
              (item) =>
                item.device === principal.device.id && !isExpired(item.expires),
            )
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
      const principal = await principalOfToken(bearer(req));
      if (principal.kind !== "device") {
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

    if (pathname === "/api/auth/links/redeem" && method === "POST") {
      const principal = await principalOfToken(bearer(req));
      if (principal.kind !== "device") {
        writeJson(res, 401, { error: "unauthorized" }, true);
        return true;
      }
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
      const result =
        secret !== undefined
          ? await redeem(secret, principal.device.id).catch(() => undefined)
          : undefined;
      if (!result) {
        if (
          secret !== undefined &&
          !attemptsAllowed(redeemFailures, remote, 5)
        ) {
          writeJson(res, 429, { error: "rate_limited" }, true);
          return true;
        }
        writeJson(res, 401, { error: "invalid_link" }, true);
        return true;
      }
      redeemFailures.delete(remote);
      writeJson(res, 200, result, true);
      return true;
    }

    const principal = await principalOf(req);

    if (pathname === "/api/auth/links" && method === "POST") {
      const body = await readBody(req, LINK_BODY_LIMIT);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      const linkGrants = normalizedLinkGrants(payload?.grants);
      if (
        !payload ||
        !linkGrants ||
        (payload.label !== undefined && typeof payload.label !== "string") ||
        (payload.expiresInMinutes !== undefined &&
          typeof payload.expiresInMinutes !== "number") ||
        (payload.maxUses !== undefined && typeof payload.maxUses !== "number")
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
          ...(typeof payload.maxUses === "number"
            ? { maxUses: payload.maxUses }
            : {}),
        });
        writeJson(res, 201, result, true);
      } catch (error) {
        const status =
          typeof error === "object" && error && "status" in error
            ? Number((error as { status: unknown }).status)
            : 500;
        writeJson(
          res,
          status,
          {
            error:
              status === 500
                ? "internal_error"
                : String((error as Error).message),
          },
          true,
        );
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
      const rawId = rotating ? suffix.slice(0, -"/rotate".length) : suffix;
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
        const linkGrants =
          payload?.grants === undefined
            ? undefined
            : normalizedLinkGrants(payload.grants);
        if (
          !payload ||
          (payload.label === undefined && payload.grants === undefined) ||
          (payload.label !== undefined && typeof payload.label !== "string") ||
          (payload.grants !== undefined && !linkGrants)
        ) {
          writeJson(res, 400, { error: "invalid_request" }, true);
          return true;
        }
        try {
          const link = await updateLink(principal, id, {
            ...(typeof payload.label === "string"
              ? { label: payload.label }
              : {}),
            ...(linkGrants ? { grants: linkGrants } : {}),
          });
          if (!link) {
            writeJson(res, 404, { error: "not_found" }, true);
            return true;
          }
          writeJson(res, 200, { link }, true);
        } catch (error) {
          const status =
            typeof error === "object" && error && "status" in error
              ? Number((error as { status: unknown }).status)
              : 500;
          writeJson(
            res,
            status,
            { error: status === 500 ? "internal_error" : String(error) },
            true,
          );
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
        const status =
          typeof error === "object" && error && "status" in error
            ? Number((error as { status: unknown }).status)
            : 500;
        writeJson(
          res,
          status,
          { error: String((error as Error).message) },
          true,
        );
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
      } catch {
        writeJson(res, 500, { error: "internal_error" }, true);
      }
      return true;
    }
    return false;
  }

  return {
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
    revokeDevice,
    principalOf,
    principalOfToken,
    has,
    rightsForDevice,
    effectiveRightsForDevice,
    grant,
    editGrant,
    listVisibleDevices,
    listGrants(principal, scope) {
      if (!requireManage(principal, scope))
        throw Object.assign(new Error("forbidden"), { status: 403 });
      return grantInfo(principal, scope);
    },
    createLink,
    listLinks,
    updateLink,
    rotateLink,
    revokeLink,
    removeScope,
    scopesOf(deviceId, prefix) {
      return [
        ...new Set(
          grants
            .filter(
              (item) =>
                item.device === deviceId &&
                item.scope.startsWith(prefix) &&
                !isExpired(item.expires),
            )
            .map((item) => item.scope),
        ),
      ];
    },
    async handle(req, res) {
      return handle(req, res);
    },
  };
}
