import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DeviceInfo, Principal } from "./index.js";

interface DeviceRecord extends DeviceInfo {
  hash: string;
}

export interface GrantRecord {
  id: string;
  device: string;
  scope: string;
  rights: string[];
  link?: string;
  created: string;
  expires?: string;
}

export interface AccessLink {
  id: string;
  label: string;
  scope: string;
  rights: string[];
  secret: string;
  created: string;
  createdBy: string;
  expires?: string;
  maxUses?: number;
  uses: number;
  revoked: boolean;
  redeemedBy: string[];
}

export type ListedAccessLink = Omit<AccessLink, "secret" | "redeemedBy"> & {
  secret?: string;
};

export interface GrantInfo {
  device: Pick<DeviceInfo, "id" | "name">;
  rights: string[];
  links: string[];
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
  grant(
    deviceId: string,
    scope: string,
    rights: string[],
    options?: { link?: string; expires?: string },
  ): Promise<void>;
  setGrant(
    principal: Principal,
    deviceId: string,
    scope: string,
    rights: string[],
  ): Promise<void>;
  listGrants(principal: Principal, scope: string): GrantInfo[];
  createLink(
    principal: Principal,
    scope: string,
    rights: string[],
    options?: CreateLinkOptions,
  ): Promise<{ link: AccessLink; secret: string }>;
  listLinks(principal: Principal, scope: string): Promise<ListedAccessLink[]>;
  revokeLink(
    principal: Principal,
    id: string,
    revokeGrants: boolean,
  ): Promise<boolean>;
  removeScope(scope: string): Promise<void>;
  scopesOf(deviceId: string, prefix: string): string[];
  flush(): Promise<void>;
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
}

interface AuthOptions {
  dataDir: string;
  shareRight: (scope: string) => string;
  manageRight: (scope: string) => string;
  onDeviceChanged?: (device: DeviceInfo) => void | Promise<void>;
  onGrantsChanged?: (deviceId: string, scope: string) => void | Promise<void>;
  onLinksChanged?: (scope: string) => void | Promise<void>;
}

const WINDOW_MS = 60_000;
const BODY_LIMIT = 1024;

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
    typeof record.created === "string" &&
    (record.link === undefined || typeof record.link === "string") &&
    (record.expires === undefined || typeof record.expires === "string")
  );
}

function validLink(value: unknown): value is AccessLink {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<AccessLink>;
  return (
    typeof record.id === "string" &&
    typeof record.label === "string" &&
    typeof record.scope === "string" &&
    Array.isArray(record.rights) &&
    record.rights.every((right) => typeof right === "string") &&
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
      if (size > BODY_LIMIT) {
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
  let [devices, grants, links] = await Promise.all([
    loadArray(paths.devices, validDevice),
    loadArray(paths.grants, validGrant),
    loadArray(paths.links, validLink),
  ]);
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

  function deviceForPrincipal(principal: Principal): DeviceRecord | undefined {
    const id =
      principal.kind === "device"
        ? principal.device.id
        : principal.kind === "localhost"
          ? principal.device?.id
          : undefined;
    return id ? devices.find((device) => device.id === id) : undefined;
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
    return device ? rightsForDevice(device.id, scope).has(right) : false;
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
    grantOptions: { link?: string; expires?: string } = {},
  ): Promise<void> {
    const previous = grants;
    grants = grants.filter((item) => !isExpired(item.expires));
    grants = [
      ...grants,
      {
        id: randomId(),
        device: deviceId,
        scope,
        rights: [...new Set(rights)],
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
    return has(principal, scope, options.manageRight(scope));
  }

  function requireShare(principal: Principal, scope: string): boolean {
    return has(principal, scope, options.shareRight(scope));
  }

  function grantInfo(scope: string): GrantInfo[] {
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
          device: { id: device.id, name: device.name },
          rights: [...rightsForDevice(deviceId, scope)],
          links: [
            ...new Set(
              matching.flatMap((item) => (item.link ? [item.link] : [])),
            ),
          ],
        },
      ];
    });
  }

  async function setGrant(
    principal: Principal,
    deviceId: string,
    scope: string,
    rights: string[],
  ): Promise<void> {
    if (!requireManage(principal, scope))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    const previousMatching = grants.filter(
      (item) =>
        item.device === deviceId &&
        item.scope === scope &&
        !isExpired(item.expires),
    );
    const previousRights = new Set(
      previousMatching.flatMap((item) => item.rights),
    );
    const requested = [...new Set(rights)];
    const requestedRights = new Set(requested);
    const changedRights = [
      ...new Set([...previousRights, ...requestedRights]),
    ].filter(
      (right) => previousRights.has(right) !== requestedRights.has(right),
    );
    if (!canGrant(principal, scope, changedRights))
      throw Object.assign(new Error("rights_subset"), { status: 403 });
    const ownDevice = deviceForPrincipal(principal);
    const manageRight = options.manageRight(scope);
    if (
      !isSuperuser(principal) &&
      ownDevice?.id === deviceId &&
      has(principal, scope, manageRight) &&
      !rights.includes(manageRight)
    )
      throw Object.assign(new Error("self_lockout"), { status: 409 });
    const previous = grants;
    const previousDirectRights = new Set(
      previousMatching
        .filter((item) => !item.link)
        .flatMap((item) => item.rights),
    );
    grants = grants.filter(
      (item) =>
        !(item.device === deviceId && item.scope === scope) &&
        !isExpired(item.expires),
    );
    const linkedRights = new Set<string>();
    const created = new Date().toISOString();
    for (const previousGrant of previousMatching) {
      if (!previousGrant.link) continue;
      const linked = requested.filter((right) =>
        previousGrant.rights.includes(right),
      );
      if (!linked.length) continue;
      for (const right of linked) linkedRights.add(right);
      grants.push({
        id: randomId(),
        device: deviceId,
        scope,
        rights: linked,
        created,
        link: previousGrant.link,
        ...(previousGrant.expires ? { expires: previousGrant.expires } : {}),
      });
    }
    const directRights = requested.filter(
      (right) => previousDirectRights.has(right) || !linkedRights.has(right),
    );
    if (directRights.length)
      grants.push({
        id: randomId(),
        device: deviceId,
        scope,
        rights: directRights,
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

  async function createLink(
    principal: Principal,
    scope: string,
    rights: string[],
    linkOptions: CreateLinkOptions = {},
  ): Promise<{ link: AccessLink; secret: string }> {
    if (!scope || scope.length > 200 || !requireShare(principal, scope))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    if (!canGrant(principal, scope, rights))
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
      scope,
      rights: [...new Set(rights)],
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
    await notifyLinks(scope);
    return { link: { ...link, rights: [...link.rights] }, secret };
  }

  async function listLinks(
    principal: Principal,
    scope: string,
  ): Promise<ListedAccessLink[]> {
    if (!requireShare(principal, scope))
      throw Object.assign(new Error("forbidden"), { status: 403 });
    return links
      .filter(
        (link) =>
          link.scope === scope &&
          !link.revoked &&
          (!isExpired(link.expires) ||
            grants.some(
              (item) =>
                item.link === link.id &&
                item.scope === scope &&
                !isExpired(item.expires),
            )),
      )
      .map(({ secret, redeemedBy: _redeemedBy, ...link }) => ({
        ...link,
        rights: [...link.rights],
        ...(canGrant(principal, scope, link.rights) ? { secret } : {}),
      }));
  }

  async function revokeLink(
    principal: Principal,
    id: string,
    revokeGrants: boolean,
  ): Promise<boolean> {
    const link = links.find((item) => item.id === id);
    if (!link) return false;
    if (revokeGrants) {
      if (!requireManage(principal, link.scope))
        throw Object.assign(new Error("forbidden"), { status: 403 });
    } else if (
      !isSuperuser(principal) &&
      (!requireShare(principal, link.scope) ||
        (deviceForPrincipal(principal)?.id !== link.createdBy &&
          !canGrant(principal, link.scope, link.rights)))
    ) {
      throw Object.assign(new Error("forbidden"), { status: 403 });
    }
    const previousLinks = links;
    const previousGrants = grants;
    links = links.map((item) =>
      item.id === id ? { ...item, revoked: true } : item,
    );
    const removed = revokeGrants
      ? grants.filter((item) => item.link === id)
      : [];
    if (revokeGrants) grants = grants.filter((item) => item.link !== id);
    try {
      await save();
    } catch (error) {
      links = previousLinks;
      grants = previousGrants;
      throw error;
    }
    for (const deviceId of new Set(removed.map((item) => item.device)))
      await notifyGrants(deviceId, link.scope);
    await notifyLinks(link.scope);
    return true;
  }

  async function redeem(
    secret: string,
    deviceId: string,
  ): Promise<
    { scope: string; rights: string[]; alreadyRedeemed?: true } | undefined
  > {
    if (!devices.some((device) => device.id === deviceId)) return undefined;
    const link = links.find((item) => item.secret === secret);
    if (!link || link.revoked || isExpired(link.expires)) return undefined;
    if (link.redeemedBy.includes(deviceId)) {
      const rights = [
        ...new Set(
          grants
            .filter(
              (item) =>
                item.link === link.id &&
                item.device === deviceId &&
                item.scope === link.scope &&
                !isExpired(item.expires),
            )
            .flatMap((item) => item.rights),
        ),
      ];
      return {
        scope: link.scope,
        rights,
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
      {
        id: randomId(),
        device: deviceId,
        scope: link.scope,
        rights: [...link.rights],
        link: link.id,
        created: new Date().toISOString(),
      },
    ];
    try {
      await save();
    } catch {
      links = previousLinks;
      grants = previousGrants;
      throw new Error("Could not persist access");
    }
    await notifyGrants(deviceId, link.scope);
    return { scope: link.scope, rights: [...link.rights] };
  }

  async function removeScope(scope: string): Promise<void> {
    const previousGrants = grants;
    const previousLinks = links;
    const removed = grants.filter((item) => item.scope === scope);
    const removedLinks = links.some((item) => item.scope === scope);
    grants = grants.filter((item) => item.scope !== scope);
    links = links.filter((item) => item.scope !== scope);
    try {
      await save();
    } catch (error) {
      grants = previousGrants;
      links = previousLinks;
      throw error;
    }
    for (const deviceId of new Set(removed.map((item) => item.device)))
      await notifyGrants(deviceId, scope);
    if (removedLinks) await notifyLinks(scope);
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

  function rightsValidForRequest(value: unknown): string[] | undefined {
    const rights = cleanRights(value);
    if (
      !rights ||
      rights.length > 32 ||
      rights.some((right) => right.length > 80)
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
      const body = await readBody(req);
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
      const body = await readBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      const rights = rightsValidForRequest(payload?.rights);
      if (
        !payload ||
        typeof payload.scope !== "string" ||
        !rights ||
        (payload.label !== undefined && typeof payload.label !== "string") ||
        (payload.expiresInMinutes !== undefined &&
          typeof payload.expiresInMinutes !== "number") ||
        (payload.maxUses !== undefined && typeof payload.maxUses !== "number")
      ) {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        const result = await createLink(principal, payload.scope, rights, {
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
      const scope = url.searchParams.get("scope") ?? "";
      try {
        writeJson(res, 200, await listLinks(principal, scope), true);
      } catch {
        writeJson(res, 403, { error: "forbidden" }, true);
      }
      return true;
    }

    const linkPrefix = "/api/auth/links/";
    if (pathname.startsWith(linkPrefix) && method === "DELETE") {
      let id = "";
      try {
        id = decodeURIComponent(pathname.slice(linkPrefix.length));
      } catch {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      if (!id || id.includes("/")) {
        writeJson(res, 404, { error: "not_found" }, true);
        return true;
      }
      try {
        if (
          !(await revokeLink(
            principal,
            id,
            url.searchParams.get("revokeGrants") === "1",
          ))
        ) {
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
      writeJson(res, 200, grantInfo(scope), true);
      return true;
    }

    if (pathname === "/api/auth/grants" && method === "PUT") {
      const body = await readBody(req);
      if (body === "aborted") return true;
      if (body === "too_large") {
        writeJson(res, 413, { error: "body_too_large" }, true);
        return true;
      }
      const payload = parseObject(body);
      const rights = rightsValidForRequest(payload?.rights);
      if (
        !payload ||
        typeof payload.scope !== "string" ||
        typeof payload.device !== "string" ||
        !rights
      ) {
        writeJson(res, 400, { error: "invalid_request" }, true);
        return true;
      }
      try {
        await setGrant(principal, payload.device, payload.scope, rights);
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

    if (pathname === "/api/auth/devices" && method === "GET") {
      if (!isSuperuser(principal)) {
        writeJson(res, 403, { error: "forbidden" }, true);
        return true;
      }
      writeJson(res, 200, devices.map(publicInfo), true);
      return true;
    }
    const devicePrefix = "/api/auth/devices/";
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
    grant,
    setGrant,
    listGrants(principal, scope) {
      if (!requireManage(principal, scope))
        throw Object.assign(new Error("forbidden"), { status: 403 });
      return grantInfo(scope);
    },
    createLink,
    listLinks,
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
