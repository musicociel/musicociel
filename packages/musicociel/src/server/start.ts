import { createServer as createHttpServer } from "node:http";
import { networkInterfaces } from "node:os";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import QRCode from "qrcode";
import { sections } from "@musicociel/chordpro";
import {
  createAccountStore,
  createDeviceAuth,
  createOidcManager,
  hashSessionToken,
  patFromAuthHeader,
  sanitizeDeviceName,
  sessionTokenFromCookie,
  type AccountStore,
} from "@musicociel/auth/server";
import {
  loadServerConfig,
  normalizePublicUrl,
  type OidcProviderConfig,
} from "./config.js";
import { createAccountRouteHandler } from "./account-routes.js";
export { runUsersCli, usersCliUsageText } from "./users-cli.js";
import {
  ConflictError,
  createReadApi,
  DirtyError,
  IgnoredPathError,
  IsDirectoryError,
  isGitObjectId,
  NotFoundError,
  openWorkingCopy,
  ProtectedPathError,
} from "@musicociel/git-server";
import type { WorkingCopy as GitWorkingCopy } from "@musicociel/git-server";
import { createLiveServer } from "@musicociel/live/server";
import type { LiveServer } from "@musicociel/live/server";
import { isDeviceSubject, userSubject, type Principal } from "@musicociel/auth";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionPlanEntry, SessionState } from "../protocol/index.js";
import {
  isSessionPlan,
  isSessionState,
  sessionMaxSlideLines,
} from "../protocol/index.js";
import {
  DISPLAY_ASSIGNMENT_SESSION_RIGHT,
  LIBRARY_RIGHTS,
  SERVER_RIGHTS,
  SESSION_RIGHTS,
  expandRights,
  rightsForScope,
} from "../protocol/rights.js";
import { parseSong, scanLibrary } from "../core/index.js";
import type { LibraryScan } from "../core/index.js";

export interface LibraryConfig {
  name: string;
  path: string;
}

interface ManagedLibrary {
  name: string;
  public: boolean;
  createdAt: string;
}

type DisplayAssignments = Record<string, string>;
type DisplayMode = "projector" | "obs";
type DisplayModes = Record<string, DisplayMode>;

interface DisplaysFile {
  assignments: DisplayAssignments;
  modes: DisplayModes;
}

interface LibraryMetadata {
  source: "cli" | "managed";
  public: boolean;
  createdAt?: string;
}

export interface PlanRefresh {
  entryId: string;
  library: string;
  path: string;
  oldCommit: string;
  newCommit: string;
}

export function applyPlanRefresh(
  currentPlan: unknown,
  updates: PlanRefresh[],
): SessionPlanEntry[] | undefined {
  if (!isSessionPlan(currentPlan)) return undefined;
  const updatesByEntry = new Map<string, PlanRefresh>();
  for (const update of updates) updatesByEntry.set(update.entryId, update);
  let changed = false;
  const plan = currentPlan.map((entry) => {
    const update = updatesByEntry.get(entry.id);
    if (
      !update ||
      entry.library !== update.library ||
      entry.path !== update.path ||
      entry.commit !== update.oldCommit
    )
      return entry;
    changed = true;
    return { ...entry, commit: update.newCommit };
  });
  return changed ? plan : undefined;
}

export interface ServerConfig {
  libraries?: LibraryConfig[] | Record<string, string>;
  dataDir?: string;
  port?: number;
  host?: string;
  publicUrl?: string;
  admins?: string[];
  bootstrap?: boolean;
  oidcProviders?: OidcProviderConfig[];
  oidcFetch?: typeof fetch;
}

export interface ServerLibraryFile {
  path: string;
  size: number;
  sha256: string;
}

export interface ServerLibrary {
  readonly dir: string;
  head(): Promise<string>;
  listFiles(commit?: string): Promise<ServerLibraryFile[]>;
  readFile(path: string, commit?: string): Promise<Uint8Array>;
  commitChanges(
    changes: Array<{ path: string; content: Uint8Array | string | null }>,
    options: { message: string; author: { name: string; email: string } },
    commitOptions?: {
      baseCommit?: string;
      beforeCommit?: () => void | Promise<void>;
    },
  ): Promise<string>;
  watch(onChange: (head: string) => void): Promise<() => void>;
}

interface ServerHandle {
  address(): { address: string; port: number } | string | null;
}

const sessionRights = SESSION_RIGHTS;
const serverRights = SERVER_RIGHTS;
const serverRightsSet = new Set<string>(serverRights);
const libraryRights = LIBRARY_RIGHTS;

export interface RunningServer {
  readonly server: ServerHandle;
  readonly port: number;
  readonly host: string;
  readonly libraries: ReadonlyMap<string, ServerLibrary>;
  readonly bootstrapLink?: string;
  hasAnyAdmin(): boolean;
  createAccessLink(rights?: string[]): Promise<string>;
  close(): Promise<void>;
}

export async function scanWorkingCopy(
  library: ServerLibrary,
  commit?: string,
): Promise<LibraryScan> {
  const files = await library.listFiles(commit);
  return scanLibrary({
    files,
    read: async (path) =>
      Buffer.from(await library.readFile(path, commit)).toString("utf8"),
  });
}

export function defaultDataDir(): string {
  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"),
    "musicociel",
  );
}

function normalizeCliLibraries(config: ServerConfig): LibraryConfig[] {
  if (Array.isArray(config.libraries)) return config.libraries;
  if (config.libraries)
    return Object.entries(config.libraries).map(([name, path]) => ({
      name,
      path,
    }));
  return [];
}

async function loadManagedLibraries(
  dataDir: string,
): Promise<ManagedLibrary[]> {
  let contents: string;
  try {
    contents = await readFile(join(dataDir, "libraries.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const value: unknown = JSON.parse(contents);
  if (!Array.isArray(value))
    throw new Error("Managed libraries file must contain an array");
  const libraries: ManagedLibrary[] = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== "object" ||
      !("name" in item) ||
      typeof item.name !== "string" ||
      !validLibraryName(item.name) ||
      !("public" in item) ||
      typeof item.public !== "boolean" ||
      !("createdAt" in item) ||
      typeof item.createdAt !== "string" ||
      !Number.isFinite(Date.parse(item.createdAt))
    )
      throw new Error("Managed libraries file contains an invalid library");
    libraries.push({
      name: item.name,
      public: item.public,
      createdAt: item.createdAt,
    });
  }
  assertUniqueLibraryNames(libraries);
  return libraries;
}

async function saveManagedLibraries(
  dataDir: string,
  libraries: ManagedLibrary[],
): Promise<void> {
  const filePath = join(dataDir, "libraries.json");
  const temporaryPath = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(libraries, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function loadDisplaysFile(dataDir: string): Promise<DisplaysFile> {
  let contents: string;
  try {
    contents = await readFile(join(dataDir, "displays.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { assignments: {}, modes: {} };
    throw error;
  }
  const value: unknown = JSON.parse(contents);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Displays file must contain an assignment object");
  const assignments = (value as { assignments?: unknown }).assignments;
  if (
    !assignments ||
    typeof assignments !== "object" ||
    Array.isArray(assignments)
  )
    throw new Error("Displays file must contain an assignment object");
  const assignmentsResult: DisplayAssignments = {};
  for (const [device, room] of Object.entries(assignments)) {
    if (!device || typeof room !== "string" || !room)
      throw new Error("Displays file contains an invalid assignment");
    assignmentsResult[device] = room;
  }
  const modes = (value as { modes?: unknown }).modes;
  const modesResult: DisplayModes = {};
  if (modes !== undefined) {
    if (!modes || typeof modes !== "object" || Array.isArray(modes))
      throw new Error("Displays file must contain a mode object");
    for (const [device, mode] of Object.entries(modes)) {
      if (!device || (mode !== "projector" && mode !== "obs"))
        throw new Error("Displays file contains an invalid mode");
      modesResult[device] = mode;
    }
  }
  return { assignments: assignmentsResult, modes: modesResult };
}

async function saveDisplaysFile(
  dataDir: string,
  displays: DisplaysFile,
): Promise<void> {
  const filePath = join(dataDir, "displays.json");
  const temporaryPath = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(displays, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function assertUniqueLibraryNames(libraries: Array<{ name: string }>): void {
  const names = new Set<string>();
  for (const library of libraries) {
    const normalized = library.name.toLowerCase();
    if (names.has(normalized))
      throw new Error(`Duplicate library name: ${library.name}`);
    names.add(normalized);
  }
}

type PrincipalResolver = (
  req: IncomingMessage,
  token?: string,
) => Principal | Promise<Principal>;

function testPrincipalResolver(
  config: ServerConfig,
): PrincipalResolver | undefined {
  if (process.env.NODE_ENV !== "test") return undefined;
  return (config as ServerConfig & { testPrincipalOf?: PrincipalResolver })
    .testPrincipalOf;
}

function webSocketBearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers["sec-websocket-protocol"];
  const protocols = (Array.isArray(header) ? header : header ? [header] : [])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim());
  if (!protocols.includes("musicociel")) return undefined;
  const prefix = "musicociel.bearer.";
  const bearer = protocols.find((protocol) => protocol.startsWith(prefix));
  const token = bearer?.slice(prefix.length);
  return token || undefined;
}

function hasCrossOriginHost(req: IncomingMessage, publicUrl?: string): boolean {
  const secFetchSite = req.headers["sec-fetch-site"];
  if (secFetchSite === "cross-site") return true;
  const allowedHosts = new Set<string>();
  if (req.headers.host) allowedHosts.add(req.headers.host.toLowerCase());
  if (publicUrl) {
    try {
      allowedHosts.add(new URL(publicUrl).host.toLowerCase());
    } catch {
      // Ignore invalid publicUrl.
    }
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (allowedHosts.size === 0) return true;
    try {
      return !allowedHosts.has(new URL(origin).host.toLowerCase());
    } catch {
      return true;
    }
  }
  const referer = req.headers.referer;
  if (
    referer !== undefined &&
    !req.headers.authorization &&
    Boolean(req.headers.cookie)
  ) {
    if (allowedHosts.size === 0) return true;
    try {
      return !allowedHosts.has(new URL(referer).host.toLowerCase());
    } catch {
      return true;
    }
  }
  return false;
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

export function advertisedUrls(
  host: string,
  port: number,
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): string[] {
  const urls = new Set<string>();
  const normalizedHost = host.toLowerCase().replace(/^\[|\]$/g, "");
  const wildcard = normalizedHost === "0.0.0.0" || normalizedHost === "::";
  const includeIpv4 = wildcard;
  const includeIpv6 = normalizedHost === "::";
  const urlHost =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  if (!wildcard) return [`http://${urlHost}:${port}`];
  for (const values of Object.values(interfaces)) {
    for (const value of values ?? []) {
      if (value.family === "IPv4" && !value.internal && includeIpv4)
        urls.add(`http://${value.address}:${port}`);
      if (
        value.family === "IPv6" &&
        !value.internal &&
        includeIpv6 &&
        !/^fe[89ab][0-9a-f]:/iu.test(value.address)
      )
        urls.add(`http://[${value.address}]:${port}`);
    }
  }
  return [...urls];
}

export function adminAccessMessage(_host: string, _port: number): string {
  return "Use --pair=admin to create a one-use admin link, or --admin <subject> to configure admins.";
}

async function bodyBytes(
  req: IncomingMessage,
  limit = 8 * 1024 * 1024,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit)
      throw Object.assign(new Error("Request body too large"), {
        statusCode: 413,
      });
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function mimeType(path: string): string {
  const ext = extname(path).toLowerCase();
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".cho": "text/plain; charset=utf-8",
    ".crd": "text/plain; charset=utf-8",
    ".chopro": "text/plain; charset=utf-8",
    ".chordpro": "text/plain; charset=utf-8",
    ".pro": "text/plain; charset=utf-8",
    ".opensong": "text/plain; charset=utf-8",
    ".xml": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
  };
  return types[ext] ?? "application/octet-stream";
}

function validRepositoryPath(path: string): boolean {
  return (
    !!path &&
    !path.includes("\0") &&
    !path.startsWith("/") &&
    !/^[a-zA-Z]:(?:$|[\\/])/.test(path) &&
    !path.includes("\\") &&
    !path
      .split("/")
      .some(
        (segment) =>
          !segment ||
          segment === "." ||
          segment === ".." ||
          segment.toLowerCase() === ".git",
      )
  );
}

function validLibraryName(name: string): boolean {
  return /^[a-z0-9](?:[a-z0-9_-]{0,62})$/i.test(name);
}

async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const packageRoot =
    basename(moduleDirectory) === "server"
      ? resolve(moduleDirectory, "../..")
      : resolve(moduleDirectory, "..");
  const root = join(packageRoot, "build", "client");
  const url = new URL(req.url ?? "/", "http://localhost");
  const rawPath = (req.url ?? "/").split("?", 1)[0]!;
  let decodedRawPath: string;
  try {
    decodedRawPath = decodeURIComponent(rawPath);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const shouldFallback =
    req.method === "GET" &&
    url.pathname !== "/api" &&
    !url.pathname.startsWith("/api/") &&
    url.pathname !== "/server.json" &&
    url.pathname !== "/ws";
  const serveAppShell = async () => {
    const index = join(root, "index.html");
    try {
      const bytes = await readFile(index);
      res
        .writeHead(200, {
          "Content-Type": mimeType(index),
          "X-Content-Type-Options": "nosniff",
        })
        .end(bytes);
    } catch {
      try {
        await stat(root);
        res.writeHead(404).end();
      } catch {
        res
          .writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
          .end("Musicociel client not built.");
      }
    }
  };
  let requested: string;
  try {
    requested =
      url.pathname === "/"
        ? "index.html"
        : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (
    !requested ||
    decodedRawPath.includes("\\") ||
    decodedRawPath.includes(":") ||
    decodedRawPath.includes("\0") ||
    requested.includes("\\") ||
    requested.includes(":") ||
    requested.includes("\0") ||
    isAbsolute(requested)
  ) {
    if (shouldFallback) await serveAppShell();
    else res.writeHead(400).end();
    return;
  }
  const resolved = resolve(root, requested);
  const rel = relative(root, resolved);
  if (isAbsolute(rel) || rel.startsWith("..")) {
    res.writeHead(403).end();
    return;
  }
  try {
    await stat(root);
  } catch {
    if (shouldFallback) {
      await serveAppShell();
    } else {
      res.writeHead(404).end();
    }
    return;
  }
  try {
    const bytes = await readFile(resolved);
    res
      .writeHead(200, {
        "Content-Type": mimeType(resolved),
        "X-Content-Type-Options": "nosniff",
      })
      .end(bytes);
  } catch {
    if (shouldFallback) {
      await serveAppShell();
      return;
    }
    res.writeHead(404).end();
  }
}

export async function startServer(
  config: ServerConfig = {},
): Promise<RunningServer> {
  const host = config.host ?? "0.0.0.0";
  const requestedPort = config.port ?? 8080;
  let serverPort = requestedPort;
  const dataDir = resolve(config.dataDir ?? defaultDataDir());
  const principalResolver = testPrincipalResolver(config);
  await mkdir(dataDir, { recursive: true });
  const realDataDir = await realpath(dataDir);
  const cliLibraryConfigs = normalizeCliLibraries(config);
  let managedLibraries = await loadManagedLibraries(realDataDir);
  let displays = await loadDisplaysFile(realDataDir);
  let displayMutationQueue: Promise<void> = Promise.resolve();
  async function mutateDisplays(
    mutate: (current: DisplaysFile) => DisplaysFile,
  ): Promise<void> {
    const previous = displayMutationQueue;
    let release!: () => void;
    displayMutationQueue = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    await previous;
    try {
      const next = mutate(displays);
      await saveDisplaysFile(realDataDir, next);
      displays = next;
    } finally {
      release();
    }
  }
  const libraryConfigs = [
    ...cliLibraryConfigs,
    ...managedLibraries.map((library) => ({
      name: library.name,
      path: join(realDataDir, "libraries", library.name),
    })),
  ];
  assertUniqueLibraryNames(libraryConfigs);
  const libraryMetadata = new Map<string, LibraryMetadata>();
  for (const library of cliLibraryConfigs)
    libraryMetadata.set(library.name, { source: "cli", public: true });
  for (const library of managedLibraries)
    libraryMetadata.set(library.name, {
      source: "managed",
      public: library.public,
      createdAt: library.createdAt,
    });
  if (managedLibraries.length)
    await mkdir(join(realDataDir, "libraries"), { recursive: true });
  for (const library of libraryConfigs) {
    if (!validLibraryName(library.name))
      throw new Error(`Invalid library name: ${library.name}`);
    await mkdir(library.path, { recursive: true });
    const realLibraryPath = await realpath(library.path);
    if (libraryMetadata.get(library.name)?.source === "managed") {
      if (resolve(realLibraryPath) !== resolve(library.path))
        throw new Error(
          `Managed library "${library.name}" must use its data directory path`,
        );
      continue;
    }
    const relativeDataDir = relative(realLibraryPath, realDataDir);
    if (
      relativeDataDir === "" ||
      (relativeDataDir !== ".." &&
        !relativeDataDir.startsWith(`..${sep}`) &&
        !isAbsolute(relativeDataDir))
    )
      throw new Error(
        `Data directory must not be inside or equal to library "${library.name}"`,
      );
    const relativeLibraryPath = relative(realDataDir, realLibraryPath);
    if (
      relativeLibraryPath === "" ||
      (relativeLibraryPath !== ".." &&
        !relativeLibraryPath.startsWith(`..${sep}`) &&
        !isAbsolute(relativeLibraryPath))
    )
      throw new Error(
        `Library "${library.name}" must not be inside or equal to the data directory`,
      );
  }
  const liveServerRef: { current?: LiveServer } = {};
  const accountsRef: { current?: AccountStore } = {};
  const auth = await createDeviceAuth({
    dataDir,
    expandRights,
    isUserPrincipalActive: (principal) => {
      const store = accountsRef.current;
      if (!store) return true;
      if (principal.patId && !store.isPatActive(principal.patId)) return false;
      if (
        principal.sessionTokenHash &&
        !store.isSessionActive(principal.sessionTokenHash)
      )
        return false;
      if (principal.user) {
        const accountUser = store.getUser(principal.user.id);
        if (accountUser?.disabled) return false;
      }
      return true;
    },
    manageRightFor: (scope) =>
      scope.startsWith("display:")
        ? { scope: "server", right: "admin" }
        : { scope, right: "admin" },
    isValidRight: (scope, right) => rightsForScope(scope).includes(right),
    isProtected: (scope, deviceId) => {
      if (!scope.startsWith("session:")) return false;
      const roomId = scope.slice("session:".length);
      return (
        liveServerRef.current
          ?.listRooms()
          .some((room) => room.id === roomId && room.createdBy === deviceId) ??
        false
      );
    },
    visibleDeviceIds: (principal) =>
      liveServerRef.current
        ?.listRooms()
        .filter((room) =>
          auth.has(principal, `session:${room.id}`, "listParticipants"),
        )
        .flatMap(
          (room) =>
            liveServerRef.current
              ?.listParticipants(room.id)
              .map((participant) => participant.id) ?? [],
        ) ?? [],
    onDeviceChanged: (device) => {
      void liveServerRef.current?.renameParticipant(
        device.id,
        sanitizeDeviceName(device.name),
      );
    },
    onGrantsChanged: (subject, scope) => {
      const room = scope.startsWith("session:")
        ? scope.slice("session:".length)
        : undefined;
      if (isDeviceSubject(subject)) {
        const deviceId = subject.slice("device:".length);
        if (
          scope === "server" &&
          !auth.effectiveRightsForDevice(deviceId, "server").has("display")
        )
          void mutateDisplays((current) => {
            const assignments = { ...current.assignments };
            delete assignments[deviceId];
            return { ...current, assignments };
          }).catch(() => undefined);
        void liveServerRef.current?.refreshAccess(room, deviceId);
      } else {
        void liveServerRef.current?.refreshAccess(room);
      }
    },
    onLinksChanged: (scope) => {
      if (scope.startsWith("session:"))
        void liveServerRef.current?.notifyRoom(
          scope.slice("session:".length),
          "linksChanged",
          (principal) => auth.has(principal as Principal, scope, "admin"),
        );
    },
  });
  const fileConfig = await loadServerConfig(realDataDir);
  const publicUrl =
    normalizePublicUrl(config.publicUrl) ?? fileConfig.publicUrl;
  const oidcProviders = config.oidcProviders ?? fileConfig.auth.oidc;
  const accounts = await createAccountStore(join(realDataDir, "auth"));
  accountsRef.current = accounts;
  const mergedAdmins = [
    ...new Set([...fileConfig.admins, ...(config.admins ?? [])]),
  ];
  const directAdminSubjects: string[] = [];
  const adminIdentities: string[] = [];
  for (const entry of mergedAdmins) {
    if (entry.startsWith("local:") || entry.startsWith("oidc:")) {
      adminIdentities.push(entry);
      if (entry.startsWith("local:")) {
        const found = accounts.findUserByLocalUsername(
          entry.slice("local:".length),
        );
        if (found) directAdminSubjects.push(userSubject(found.id));
      }
    } else {
      directAdminSubjects.push(entry);
    }
  }
  if (directAdminSubjects.length) await auth.seedAdmins(directAdminSubjects);
  const oidc = createOidcManager(oidcProviders, {
    signer: auth.cookieSigner,
    ...(config.oidcFetch ? { fetchImpl: config.oidcFetch } : {}),
  });
  async function resolvePrincipal(
    req: IncomingMessage,
    token?: string,
  ): Promise<Principal> {
    if (principalResolver) return principalResolver(req, token);
    const patToken = patFromAuthHeader(req.headers.authorization);
    if (patToken) {
      const resolvedPat = await accounts.resolvePat(patToken);
      if (!resolvedPat) return {};
      return {
        user: resolvedPat.user,
        patId: resolvedPat.pat.id,
        ...(resolvedPat.pat.scopes
          ? { patScopes: resolvedPat.pat.scopes }
          : {}),
      };
    }
    const base = await auth.principalOf(req, token);
    const sessionToken = sessionTokenFromCookie(
      req.headers.cookie,
      auth.cookieSigner,
    );
    if (!sessionToken) return base;
    const user = await accounts.resolveSession(sessionToken);
    return user
      ? {
          ...base,
          user,
          sessionTokenHash: hashSessionToken(sessionToken),
        }
      : base;
  }
  function isSecureRequest(req: IncomingMessage): boolean {
    if (publicUrl?.startsWith("https://")) return true;
    const proto = req.headers["x-forwarded-proto"];
    if (typeof proto === "string" && proto.split(",")[0]?.trim() === "https")
      return true;
    return Boolean((req.socket as { encrypted?: boolean }).encrypted);
  }
  function baseUrlOf(req: IncomingMessage): string {
    if (publicUrl) return publicUrl;
    const proto = isSecureRequest(req) ? "https" : "http";
    const reqHost = req.headers.host ?? `localhost:${String(serverPort)}`;
    return `${proto}://${reqHost}`;
  }
  const handleAccountRoutes = createAccountRouteHandler({
    auth,
    accounts,
    oidc,
    adminIdentities,
    ...(publicUrl ? { publicUrl } : {}),
    onSessionChange: () => {
      void liveServerRef.current?.refreshAccess();
    },
    baseUrlOf,
    isSecureRequest,
    writeJson,
  });
  function canAssignDisplayToSession(
    principal: Principal,
    roomId: string,
  ): boolean {
    return auth.has(
      principal,
      `session:${roomId}`,
      DISPLAY_ASSIGNMENT_SESSION_RIGHT,
    );
  }
  function libraryRightsFor(
    principal: Principal,
    name: string,
  ): { view: boolean; edit: boolean; admin: boolean } {
    const metadata = libraryMetadata.get(name);
    if (!metadata) return { view: false, edit: false, admin: false };
    const scope = `library:${name}`;
    return {
      view: metadata.public || auth.has(principal, scope, "view"),
      edit: auth.has(principal, scope, "edit"),
      admin: auth.has(principal, scope, "admin"),
    };
  }
  function apiCommitAuthor(principal: Principal): {
    name: string;
    email: string;
  } {
    if (principal.user) {
      const name =
        principal.user.name.replace(/[<>\p{Cc}]/gu, "").trim() ||
        principal.user.id;
      return { name, email: `${principal.user.id}@musicociel.invalid` };
    }
    const device = principal.device;
    if (!device)
      return {
        name: "Musicociel",
        email: "musicociel@musicociel.invalid",
      };
    const name =
      (device.label ?? device.name).replace(/[<>\p{Cc}]/gu, "").trim() ||
      `Device ${device.code}`;
    return { name, email: `${device.id}@musicociel.invalid` };
  }
  const libraries = new Map<string, GitWorkingCopy>();
  for (const library of libraryConfigs) {
    const options =
      libraryMetadata.get(library.name)?.source === "managed"
        ? { init: true, standalone: true }
        : { init: true };
    libraries.set(library.name, await openWorkingCopy(library.path, options));
  }
  const readApi = createReadApi(
    libraries,
    async (req, name, route, path, commit) => {
      const principal = await resolvePrincipal(req);
      if (libraryRightsFor(principal, name).view) return true;
      if (route !== "at" || !path || !commit) return false;
      return Boolean(
        liveServerRef.current
          ?.listRooms()
          .some(
            (room) =>
              auth.has(principal, `session:${room.id}`, "view") &&
              isSessionPlan(room.plan) &&
              room.plan.some(
                (entry) =>
                  entry.library === name &&
                  entry.path === path &&
                  entry.commit === commit,
              ),
          ),
      );
    },
  );
  const sessionSectionCounts = new Map<string, number>();
  const sessionSectionsCache = new Map<string, ReturnType<typeof sections>>();
  const sessionSectionsKey = (entry: SessionPlanEntry, maxLines: number) =>
    `${entry.library}\0${entry.commit}\0${entry.path}\0${maxLines}`;
  async function loadSessionSections(
    entry: SessionPlanEntry,
    maxLines: number,
  ): Promise<ReturnType<typeof sections> | undefined> {
    const key = sessionSectionsKey(entry, maxLines);
    const count = sessionSectionCounts.get(key);
    const cached = sessionSectionsCache.get(key);
    if (count !== undefined && cached) return cached;
    const library = libraries.get(entry.library);
    if (!library) return undefined;
    try {
      const source = await library.readFile(entry.path, entry.commit);
      let songSections: ReturnType<typeof sections>;
      try {
        songSections = sections(
          parseSong(entry.path, source.toString("utf8")),
          { maxLines },
        );
      } catch {
        songSections = [];
      }
      sessionSectionCounts.set(key, songSections.length);
      sessionSectionsCache.set(key, songSections);
      return songSections;
    } catch {
      return undefined;
    }
  }
  const live = await createLiveServer({
    dataDir,
    canCreate: (principal) =>
      auth.has(principal as Principal, "server", "createSessions"),
    authorize: (principalValue, roomId, action) => {
      const principal = principalValue as Principal;
      const scope = `session:${roomId}`;
      if (action === "join") return auth.has(principal, scope, "view");
      if (action === "listParticipants")
        return auth.has(principal, scope, "listParticipants");
      if (action === "setPlan") return auth.has(principal, scope, "editPlan");
      if (action === "end") return auth.has(principal, scope, "admin");
      const required = [
        ...(Object.hasOwn(action.patch, "entry") ? ["setSong"] : []),
        ...(Object.hasOwn(action.patch, "slide") ? ["setSlide"] : []),
        ...(Object.hasOwn(action.patch, "maxSlideLines") ? ["editPlan"] : []),
      ];
      return (
        required.length > 0 &&
        required.every((right) => auth.has(principal, scope, right))
      );
    },
    participantOf: (principalValue) => {
      const principal = principalValue as Principal;
      if (principal.device) {
        const device = auth.getDevice(principal.device.id) ?? principal.device;
        return {
          id: device.id,
          name: sanitizeDeviceName(
            principal.user?.name ?? device.label ?? device.name,
          ),
        };
      }
      if (principal.user) {
        return {
          id: `user:${principal.user.id}`,
          name: sanitizeDeviceName(principal.user.name),
        };
      }
      return { id: "anonymous", name: "Guest" };
    },
    onCreate: async (principalValue, roomId) => {
      const principal = principalValue as Principal;
      const scope = `session:${roomId}`;
      if (principal.user) {
        await auth.grantSubject(
          `user:${principal.user.id}`,
          scope,
          [...sessionRights],
          { grantedBy: `user:${principal.user.id}` },
        );
      } else if (principal.device) {
        await auth.grant(principal.device.id, scope, [...sessionRights], {
          grantedBy: principal.device.id,
        });
      }
    },
    onEnd: async (_principal, roomId) => {
      await mutateDisplays((current) => ({
        ...current,
        assignments: Object.fromEntries(
          Object.entries(current.assignments).filter(
            ([, assignedRoom]) => assignedRoom !== roomId,
          ),
        ),
      }));
      await auth.removeScope(`session:${roomId}`);
    },
    validatePlan: async (value, context) => {
      if (!isSessionPlan(value)) return false;
      const entries = value as SessionPlanEntry[];
      const previousPlan = isSessionPlan(context?.previousPlan)
        ? (context.previousPlan as SessionPlanEntry[])
        : undefined;
      const changedEntries = previousPlan
        ? entries.filter((entry) => {
            const previous = previousPlan.find((item) => item.id === entry.id);
            return (
              !previous ||
              previous.library !== entry.library ||
              previous.path !== entry.path ||
              previous.commit !== entry.commit
            );
          })
        : entries;
      if (context?.principal !== undefined) {
        if (
          changedEntries.some(
            (entry) =>
              !libraryRightsFor(context.principal as Principal, entry.library)
                .view,
          )
        )
          return false;
      }
      for (const entry of changedEntries) {
        const library = libraries.get(entry.library);
        if (!library) return false;
        try {
          await library.readFile(entry.path, entry.commit);
        } catch {
          return false;
        }
      }
      return true;
    },
    validateState: async (value, plan) => {
      if (!isSessionState(value) || !isSessionPlan(plan)) return false;
      const state = value as SessionState;
      if (
        (state.entry && !plan.some((entry) => entry.id === state.entry)) ||
        (state.slide && !plan.some((entry) => entry.id === state.slide?.entry))
      )
        return false;
      if (!state.slide || state.slide.entry !== state.entry) return true;
      const slideEntry = plan.find((entry) => entry.id === state.slide?.entry);
      if (!slideEntry) return false;
      const songSections = await loadSessionSections(
        slideEntry,
        sessionMaxSlideLines(state),
      );
      return Boolean(songSections && state.slide.section < songSections.length);
    },
    normalizeState: async (value, planValue, previousValue) => {
      if (!isSessionState(value) || !isSessionPlan(planValue)) return value;
      const sourceState = value as SessionState;
      const state: SessionState = {
        ...sourceState,
        ...(sourceState.slide ? { slide: { ...sourceState.slide } } : {}),
      };
      const previousState = isSessionState(previousValue)
        ? previousValue
        : undefined;
      if (
        state.entry === previousState?.entry &&
        !planValue.some((entry) => entry.id === state.entry)
      )
        delete state.entry;
      if (state.slide) {
        const slideEntry = planValue.find(
          (entry) => entry.id === state.slide?.entry,
        );
        if (slideEntry) {
          const maxLines = sessionMaxSlideLines(state);
          const songSections = await loadSessionSections(slideEntry, maxLines);
          if (!songSections) return state;
          if (
            previousState?.slide?.entry === state.slide.entry &&
            state.slide.section === previousState.slide.section &&
            sessionMaxSlideLines(previousState) !== maxLines
          ) {
            const previousSections = await loadSessionSections(
              slideEntry,
              sessionMaxSlideLines(previousState),
            );
            const previousSection =
              previousSections?.[previousState.slide.section];
            const remappedSection = previousSection
              ? songSections.findIndex(
                  (section) =>
                    section.startLine <= previousSection.startLine &&
                    section.endLine >= previousSection.startLine,
                )
              : -1;
            if (remappedSection >= 0)
              state.slide = { ...state.slide, section: remappedSection };
          }
          if (state.slide.entry === state.entry) {
            if (songSections.length === 0) {
              const current = { ...state };
              delete current.slide;
              return current;
            }
            if (state.slide.section >= songSections.length)
              return {
                ...state,
                slide: {
                  ...state.slide,
                  section: songSections.length - 1,
                },
              };
          }
        }
      }
      if (
        state.slide &&
        !planValue.some((entry) => entry.id === state.slide?.entry)
      )
        delete state.slide;
      if (!state.entry && !state.slide && state.maxSlideLines === undefined)
        return null;
      return state;
    },
    principalOf: (req) => resolvePrincipal(req, webSocketBearerToken(req)),
  });
  liveServerRef.current = live;
  try {
    await live.ready;
    const activeRooms = new Set(live.listRooms().map((room) => room.id));
    const validAssignments = Object.fromEntries(
      Object.entries(displays.assignments).filter(
        ([deviceId, roomId]) =>
          activeRooms.has(roomId) &&
          auth.getDevice(deviceId) !== undefined &&
          auth.effectiveRightsForDevice(deviceId, "server").has("display"),
      ),
    );
    if (
      Object.keys(validAssignments).length !==
      Object.keys(displays.assignments).length
    ) {
      await mutateDisplays((current) => ({
        ...current,
        assignments: validAssignments,
      }));
    }
  } catch (cause) {
    await live.close().catch(() => undefined);
    throw cause;
  }
  const refreshQueues = new Map<string, Promise<void>>();
  async function refreshSessionsForLibrary(
    name: string,
    commit: string,
  ): Promise<void> {
    const library = libraries.get(name);
    if (!library) return;
    for (const room of live.listRooms()) {
      if (!isSessionPlan(room.plan)) continue;
      const changes = await Promise.all(
        room.plan.map(async (entry) => {
          if (entry.library !== name) return undefined;
          try {
            const [oldContent, newContent] = await Promise.all([
              library.readFile(entry.path, entry.commit),
              library.readFile(entry.path, commit),
            ]);
            if (oldContent.equals(newContent)) return undefined;
            return {
              entryId: entry.id,
              library: name,
              path: entry.path,
              oldCommit: entry.commit,
              newCommit: commit,
            };
          } catch {
            return undefined;
          }
        }),
      );
      const updates = changes.filter(
        (update): update is PlanRefresh => update !== undefined,
      );
      if (updates.length)
        await live.updatePlan(room.id, (currentPlan) =>
          applyPlanRefresh(currentPlan, updates),
        );
    }
  }
  function scheduleLibraryRefresh(name: string, commit: string): Promise<void> {
    const previous = refreshQueues.get(name) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(() => refreshSessionsForLibrary(name, commit));
    refreshQueues.set(name, current);
    void current
      .finally(() => {
        if (refreshQueues.get(name) === current) refreshQueues.delete(name);
      })
      .catch(() => undefined);
    return current;
  }
  const stopWatching: Array<() => void> = [];
  const stopWatchingByLibrary = new Map<string, () => void>();
  try {
    for (const [name, library] of libraries) {
      const stop = await library.watch((commit) => {
        void scheduleLibraryRefresh(name, commit).catch(() => undefined);
      });
      stopWatching.push(stop);
      stopWatchingByLibrary.set(name, stop);
    }
    await Promise.all(
      [...libraries].map(async ([name, library]) =>
        scheduleLibraryRefresh(name, await library.head()),
      ),
    );
  } catch (cause) {
    for (const stop of stopWatching) stop();
    await live.close().catch(() => undefined);
    await auth.flush().catch(() => undefined);
    throw cause;
  }
  let libraryMutationQueue: Promise<void> = Promise.resolve();
  async function withLibraryMutationLock<T>(
    action: () => Promise<T>,
  ): Promise<T> {
    const previous = libraryMutationQueue;
    let release!: () => void;
    libraryMutationQueue = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }
  async function requestObject(
    req: IncomingMessage,
  ): Promise<Record<string, unknown> | undefined> {
    const bytes = await bodyBytes(req, 16 * 1024);
    try {
      const value: unknown = JSON.parse(bytes.toString("utf8"));
      return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }
  async function pathExists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  function stopWatchingLibrary(name: string): void {
    const stop = stopWatchingByLibrary.get(name);
    if (!stop) return;
    stop();
    stopWatchingByLibrary.delete(name);
    const index = stopWatching.indexOf(stop);
    if (index >= 0) stopWatching.splice(index, 1);
  }
  const server = createHttpServer((req, res) => {
    void route(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy(error instanceof Error ? error : undefined);
        return;
      }
      const status =
        typeof error === "object" && error && "statusCode" in error
          ? Number((error as { statusCode: unknown }).statusCode)
          : 500;
      writeJson(res, status, {
        error: status === 500 ? "internal_error" : "bad_request",
      });
    });
  });

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(req.method ?? "") &&
      hasCrossOriginHost(req, publicUrl)
    ) {
      writeJson(res, 403, { error: "forbidden" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const principal = await resolvePrincipal(req);
    if (await handleAccountRoutes(req, res, url, principal)) return;
    if (await auth.handle(req, res, principal)) return;
    if (url.pathname === "/server.json" && req.method === "GET") {
      writeJson(res, 200, {
        app: "musicociel",
        version: "0.0.0",
        capabilities: { edit: true, sessions: true },
        auth: {
          deviceTokens: true,
          accessLinks: true,
          localAccounts:
            accounts.hasLocalUsers() ||
            auth.has(principal, "server", "localSignup"),
          oidcProviders: oidc.listProviders(),
        },
        urls: publicUrl ? [publicUrl] : advertisedUrls(host, serverPort),
      });
      return;
    }
    if (
      (url.pathname === "/api/config" || url.pathname === "/api/me") &&
      req.method === "GET"
    ) {
      const device = principal.device;
      const rights = {
        server: serverRights.filter((right) =>
          auth.has(principal, "server", right),
        ),
        libraries: Object.fromEntries(
          [...libraries.keys()]
            .filter((name) => libraryRightsFor(principal, name).view)
            .map((name) => [
              name,
              libraryRights.filter(
                (right) => libraryRightsFor(principal, name)[right],
              ),
            ]),
        ),
      };
      const canManageAccess =
        auth.has(principal, "server", "admin") ||
        [...libraries.keys()].some((name) =>
          auth.has(principal, `library:${name}`, "admin"),
        ) ||
        live
          .listRooms(() => true)
          .some((room) => auth.has(principal, `session:${room.id}`, "admin"));
      writeJson(res, 200, {
        ...(device ? { device } : {}),
        ...(principal.user ? { user: principal.user } : {}),
        auth: {
          hasLocalAccounts: accounts.hasLocalUsers(),
          allowLocalSignup: auth.has(principal, "server", "localSignup"),
          oidcProviders: oidc.listProviders(),
        },
        superuser: auth.has(principal, "server", "admin"),
        canManageAccess,
        rights,
      });
      return;
    }
    if (url.pathname === "/api/displays" && req.method === "GET") {
      const principal = await resolvePrincipal(req);
      const rooms = new Map(live.listRooms().map((room) => [room.id, room]));
      const availableDisplays = auth.listDevices().filter((device) => {
        const displayScope = `display:${device.id}`;
        return (
          auth.effectiveRightsForDevice(device.id, "server").has("display") &&
          auth.has(principal, displayScope, "use")
        );
      });
      writeJson(
        res,
        200,
        availableDisplays.map((device) => {
          const displayName = device.label ?? device.code;
          const roomId = displays.assignments[device.id];
          const mode = displays.modes[device.id] ?? "projector";
          if (!roomId) return { id: device.id, name: displayName, mode };
          const room = rooms.get(roomId);
          if (!room || !auth.has(principal, `session:${roomId}`, "view"))
            return { id: device.id, name: displayName, mode, busy: true };
          return {
            id: device.id,
            name: displayName,
            mode,
            room: roomId,
            sessionTitle:
              room.title ??
              `Session ${new Date(room.created).toLocaleString()}`,
          };
        }),
      );
      return;
    }
    if (url.pathname === "/api/displays/me" && req.method === "GET") {
      const principal = await resolvePrincipal(req);
      const device = principal.device;
      const registeredDevice = device
        ? (auth.getDevice(device.id) ?? device)
        : undefined;
      const isDisplay = Boolean(
        registeredDevice &&
        auth
          .effectiveRightsForDevice(registeredDevice.id, "server")
          .has("display"),
      );
      writeJson(res, 200, {
        display: isDisplay,
        name: registeredDevice
          ? (registeredDevice.label ?? registeredDevice.code)
          : "",
        mode: registeredDevice
          ? (displays.modes[registeredDevice.id] ?? "projector")
          : "projector",
        ...(isDisplay && displays.assignments[registeredDevice!.id]
          ? { room: displays.assignments[registeredDevice!.id] }
          : {}),
      });
      return;
    }
    if (url.pathname === "/api/displays/me" && req.method === "PATCH") {
      const principal = await resolvePrincipal(req);
      const device = principal.device;
      if (!device) {
        writeJson(res, 401, { error: "unauthorized" });
        return;
      }
      const payload = await requestObject(req);
      if (
        !payload ||
        Object.keys(payload).some((key) => key !== "mode") ||
        (payload.mode !== "projector" && payload.mode !== "obs")
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const mode: DisplayMode = payload.mode === "obs" ? "obs" : "projector";
      if (!auth.has(principal, "server", "display")) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      await mutateDisplays((current) => ({
        ...current,
        modes: { ...current.modes, [device.id]: mode },
      }));
      writeJson(res, 200, { mode });
      return;
    }
    const displayRouteParts = url.pathname.split("/").filter(Boolean);
    if (
      displayRouteParts[0] === "api" &&
      displayRouteParts[1] === "displays" &&
      displayRouteParts.length === 3 &&
      req.method === "PUT"
    ) {
      let deviceId: string;
      try {
        deviceId = decodeURIComponent(displayRouteParts[2]!);
      } catch {
        writeJson(res, 400, { error: "invalid_id" });
        return;
      }
      const principal = await resolvePrincipal(req);
      if (principal.patId !== undefined) {
        writeJson(res, 403, { error: "pat_auth_mutation_forbidden" });
        return;
      }
      const payload = await requestObject(req);
      if (
        !payload ||
        Object.keys(payload).some((key) => key !== "room") ||
        (payload.room !== null && typeof payload.room !== "string")
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const displayScope = `display:${deviceId}`;
      const displayDevice = auth.getDevice(deviceId);
      if (
        !displayDevice ||
        !auth.effectiveRightsForDevice(deviceId, "server").has("display")
      ) {
        writeJson(res, 404, { error: "not_found" });
        return;
      }
      if (!auth.has(principal, displayScope, "use")) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      const oldRoom = displays.assignments[deviceId];
      if (payload.room === null) {
        if (oldRoom && !canAssignDisplayToSession(principal, oldRoom)) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
        await mutateDisplays((current) => {
          const assignments = { ...current.assignments };
          delete assignments[deviceId];
          return { ...current, assignments };
        });
        writeJson(res, 200, { id: deviceId, room: null });
        return;
      }
      const roomId = payload.room;
      const room = live.listRooms().find((item) => item.id === roomId);
      if (!room) {
        writeJson(res, 404, { error: "session_not_found" });
        return;
      }
      if (!canAssignDisplayToSession(principal, roomId)) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      if (
        oldRoom &&
        oldRoom !== roomId &&
        !canAssignDisplayToSession(principal, oldRoom)
      ) {
        writeJson(res, 403, { error: "display_busy" });
        return;
      }
      await auth.grant(deviceId, `session:${roomId}`, ["view"], {
        grantedBy: principal.user
          ? `user:${principal.user.id}`
          : (principal.device?.id ?? "system"),
      });
      await mutateDisplays((current) => ({
        ...current,
        assignments: {
          ...current.assignments,
          [deviceId]: roomId,
        },
      }));
      writeJson(res, 200, { id: deviceId, room: roomId });
      return;
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      const principal = await resolvePrincipal(req);
      const superuser = auth.has(principal, "server", "admin");
      const rooms = live.listRooms(
        (roomId) =>
          superuser || auth.has(principal, `session:${roomId}`, "view"),
      );
      writeJson(
        res,
        200,
        rooms.map((room) => {
          const scope = `session:${room.id}`;
          const rights = sessionRights.filter((right) =>
            auth.has(principal, scope, right),
          );
          const plan = Array.isArray(room.plan)
            ? (room.plan as SessionPlanEntry[])
            : [];
          const currentSong = plan.find(
            (entry) => entry.id === room.currentEntry,
          );
          return {
            id: room.id,
            title:
              room.title ??
              `Session ${new Date(room.created).toLocaleString()}`,
            created: room.created,
            lastActivity: room.lastActivity,
            participants: room.participants,
            ...(room.currentEntry ? { currentEntry: room.currentEntry } : {}),
            ...(currentSong?.title ? { currentSong: currentSong.title } : {}),
            rights,
          };
        }),
      );
      return;
    }
    if (url.pathname === "/api/libraries" && req.method === "GET") {
      const principal = await resolvePrincipal(req);
      const result = await Promise.all(
        [...libraries]
          .filter(([name]) => libraryRightsFor(principal, name).view)
          .map(async ([name, library]) => {
            const metadata = libraryMetadata.get(name)!;
            return {
              name,
              head: await library.head(),
              source: metadata.source,
              public: metadata.public,
              rights: libraryRightsFor(principal, name),
            };
          }),
      );
      writeJson(res, 200, result);
      return;
    }
    if (url.pathname === "/api/libraries" && req.method === "POST") {
      const principal = await resolvePrincipal(req);
      if (!auth.has(principal, "server", "admin")) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      const payload = await requestObject(req);
      if (
        typeof payload?.name === "string" &&
        !validLibraryName(payload.name)
      ) {
        writeJson(res, 400, { error: "invalid_name" });
        return;
      }
      if (
        !payload ||
        Object.keys(payload).some((key) => !["name", "public"].includes(key)) ||
        typeof payload.name !== "string" ||
        typeof payload.public !== "boolean"
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const name = payload.name;
      const isPublic = payload.public;
      await withLibraryMutationLock(async () => {
        if (
          [...libraryMetadata.keys()].some(
            (existing) => existing.toLowerCase() === name.toLowerCase(),
          )
        ) {
          writeJson(res, 409, { error: "exists" });
          return;
        }
        const librariesRoot = join(realDataDir, "libraries");
        await mkdir(librariesRoot, { recursive: true });
        if (resolve(await realpath(librariesRoot)) !== resolve(librariesRoot))
          throw new Error("Managed library directory must be inside data dir");
        const libraryPath = join(librariesRoot, name);
        try {
          await mkdir(libraryPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            writeJson(res, 409, { error: "exists" });
            return;
          }
          throw error;
        }
        let stop: (() => void) | undefined;
        try {
          const library = await openWorkingCopy(libraryPath, {
            init: true,
            standalone: true,
            initialAuthor: apiCommitAuthor(principal),
          });
          const createdHead = await library.head();
          stop = await library.watch((commit) => {
            void scheduleLibraryRefresh(name, commit).catch(() => undefined);
          });
          const record: ManagedLibrary = {
            name,
            public: isPublic,
            createdAt: new Date().toISOString(),
          };
          const next = [...managedLibraries, record];
          await saveManagedLibraries(realDataDir, next);
          managedLibraries = next;
          libraries.set(record.name, library);
          libraryMetadata.set(record.name, {
            source: "managed",
            public: record.public,
            createdAt: record.createdAt,
          });
          stopWatching.push(stop);
          stopWatchingByLibrary.set(record.name, stop);
          void scheduleLibraryRefresh(record.name, createdHead).catch(
            () => undefined,
          );
          writeJson(res, 201, { name: record.name });
        } catch (error) {
          stop?.();
          await rm(libraryPath, { recursive: true, force: true });
          throw error;
        }
      });
      return;
    }
    const libraryRouteParts = url.pathname.split("/").filter(Boolean);
    if (
      libraryRouteParts[0] === "api" &&
      libraryRouteParts[1] === "libraries" &&
      libraryRouteParts.length === 3 &&
      (req.method === "PATCH" || req.method === "DELETE")
    ) {
      let name: string;
      try {
        name = decodeURIComponent(libraryRouteParts[2]!);
      } catch {
        writeJson(res, 400, { error: "invalid_name" });
        return;
      }
      const principal = await resolvePrincipal(req);
      if (!auth.has(principal, "server", "admin")) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      let requestedPublic: boolean | undefined;
      if (req.method === "PATCH") {
        const payload = await requestObject(req);
        if (
          !payload ||
          Object.keys(payload).some((key) => key !== "public") ||
          typeof payload.public !== "boolean"
        ) {
          writeJson(res, 400, { error: "invalid_request" });
          return;
        }
        requestedPublic = payload.public;
      }
      await withLibraryMutationLock(async () => {
        const metadata = libraryMetadata.get(name);
        if (!metadata) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        if (metadata.source === "cli") {
          writeJson(res, 403, { error: "cli_library" });
          return;
        }
        if (req.method === "PATCH") {
          const previous = managedLibraries;
          const next = previous.map((library) =>
            library.name === name
              ? { ...library, public: requestedPublic! }
              : library,
          );
          await saveManagedLibraries(realDataDir, next);
          managedLibraries = next;
          libraryMetadata.set(name, { ...metadata, public: requestedPublic! });
          writeJson(res, 200, { name, public: requestedPublic });
          return;
        }
        const library = libraries.get(name);
        if (!library) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        const managedPath = join(realDataDir, "libraries", name);
        const archiveRoot = join(realDataDir, "libraries-removed");
        await mkdir(archiveRoot, { recursive: true });
        const timestamp = Date.now();
        let suffix = 0;
        let archivePath = join(archiveRoot, `${name}-${timestamp}`);
        while (await pathExists(archivePath)) {
          suffix += 1;
          archivePath = join(archiveRoot, `${name}-${timestamp}-${suffix}`);
        }
        const previous = managedLibraries;
        const next = previous.filter((item) => item.name !== name);
        libraries.delete(name);
        libraryMetadata.delete(name);
        let moved = false;
        let persisted = false;
        try {
          await rename(managedPath, archivePath);
          moved = true;
          await saveManagedLibraries(realDataDir, next);
          managedLibraries = next;
          persisted = true;
          await auth.removeScope(`library:${name}`);
          stopWatchingLibrary(name);
          res.writeHead(204).end();
        } catch (error) {
          libraries.set(name, library);
          libraryMetadata.set(name, metadata);
          if (persisted) {
            managedLibraries = previous;
            await saveManagedLibraries(realDataDir, previous).catch(
              (rollbackError: unknown) => {
                console.error(
                  "Could not restore managed libraries",
                  rollbackError,
                );
              },
            );
          }
          if (moved)
            await rename(archivePath, managedPath).catch(
              (rollbackError: unknown) => {
                console.error(
                  "Could not restore removed library",
                  rollbackError,
                );
              },
            );
          throw error;
        }
      });
      return;
    }
    if (await readApi(req, res)) return;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "api" && parts[1] === "libraries" && parts.length >= 4) {
      const name = decodeURIComponent(parts[2]!);
      const library = libraries.get(name);
      if (!library) {
        writeJson(res, 404, { error: "not_found" });
        return;
      }
      if (parts[3] === "files") {
        let path: string;
        try {
          path = decodeURIComponent(url.pathname.split("/").slice(5).join("/"));
        } catch {
          writeJson(res, 400, { error: "invalid_path" });
          return;
        }
        if (!validRepositoryPath(path)) {
          writeJson(res, 400, { error: "invalid_path" });
          return;
        }
        if (req.method === "PUT" || req.method === "DELETE") {
          const principal = await resolvePrincipal(req);
          if (!libraryRightsFor(principal, name).edit) {
            writeJson(res, 403, { error: "forbidden" });
            return;
          }
          const baseCommit = req.headers["x-base-commit"];
          if (
            baseCommit !== undefined &&
            (Array.isArray(baseCommit) || !isGitObjectId(baseCommit))
          ) {
            writeJson(res, 400, { error: "invalid_base_commit" });
            return;
          }
          const content = req.method === "PUT" ? await bodyBytes(req) : null;
          const verb = req.method === "PUT" ? "Update" : "Delete";
          try {
            const currentPrincipal = await resolvePrincipal(req);
            if (!libraryRightsFor(currentPrincipal, name).edit) {
              writeJson(res, 403, { error: "forbidden" });
              return;
            }
            const commit = await library.commitChanges(
              [{ path, content }],
              {
                message: `${verb} ${path}`,
                author: apiCommitAuthor(currentPrincipal),
              },
              {
                ...(baseCommit ? { baseCommit: String(baseCommit) } : {}),
                beforeCommit: async () => {
                  const commitPrincipal = await resolvePrincipal(req);
                  if (!libraryRightsFor(commitPrincipal, name).edit)
                    throw Object.assign(new Error("forbidden"), {
                      statusCode: 403,
                    });
                },
              },
            );
            void scheduleLibraryRefresh(name, commit).catch(
              (cause: unknown) => {
                console.error(
                  `Could not refresh live sessions after writing "${name}/${path}"`,
                  cause,
                );
              },
            );
            writeJson(res, 200, { commit });
          } catch (error) {
            if (error instanceof ConflictError) {
              writeJson(res, 409, { error: "conflict", head: error.head });
            } else if (error instanceof ProtectedPathError) {
              writeJson(res, 403, { error: "protected" });
            } else if (error instanceof IgnoredPathError) {
              writeJson(res, 409, { error: "ignored" });
            } else if (error instanceof IsDirectoryError) {
              writeJson(res, 409, { error: "is_directory" });
            } else if (error instanceof DirtyError) {
              writeJson(res, 409, { error: "dirty" });
            } else if (error instanceof NotFoundError) {
              writeJson(res, 404, { error: "not_found" });
            } else {
              throw error;
            }
          }
          return;
        }
      }
    }
    if (req.method === "GET" || req.method === "HEAD") {
      await serveStatic(req, res);
      return;
    }
    writeJson(res, 404, { error: "not_found" });
  }

  server.on("upgrade", (req, socket, head) => {
    const stream = socket as Duplex;
    if (hasCrossOriginHost(req)) {
      stream.end(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }
    void live
      .handleUpgrade(req, stream, head)
      .then((handled) => {
        if (!handled) stream.destroy();
      })
      .catch(() => stream.destroy());
  });
  try {
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      const listenHost =
        host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
      server.listen(requestedPort, listenHost, () => {
        server.off("error", reject);
        resolveListen();
      });
    });
  } catch (cause) {
    for (const stop of stopWatching) stop();
    if (server.listening) {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    }
    await live.close().catch(() => undefined);
    throw cause;
  }
  const address = server.address();
  const port =
    address && typeof address !== "string" ? address.port : requestedPort;
  serverPort = port;
  let serverClosePromise: Promise<void> | undefined;
  async function closeHttpServer(): Promise<void> {
    const attempt =
      serverClosePromise ??
      (serverClosePromise = new Promise<void>((resolveClose, rejectClose) =>
        server.close((error) => (error ? rejectClose(error) : resolveClose())),
      ));
    try {
      await attempt;
    } catch (cause) {
      if (serverClosePromise === attempt) serverClosePromise = undefined;
      throw cause;
    }
  }
  const baseUrl =
    publicUrl ??
    advertisedUrls(host, serverPort)[0] ??
    `http://localhost:${serverPort}`;
  let bootstrapLink: string | undefined;
  if (config.bootstrap !== false && !auth.hasAnyAdmin()) {
    const created = await auth.createSystemLink(
      [{ scope: "server", rights: ["admin"] }],
      { label: "Initial admin", maxUses: 1, expiresInMinutes: 15 },
    );
    bootstrapLink = `${baseUrl}/join#s=${created.secret}`;
  }
  return {
    server,
    port,
    host,
    libraries,
    ...(bootstrapLink ? { bootstrapLink } : {}),
    hasAnyAdmin() {
      return auth.hasAnyAdmin();
    },
    async createAccessLink(rights = ["edit", "createSessions"]) {
      const uniqueRights = [...new Set(rights)];
      if (
        !uniqueRights.length ||
        uniqueRights.some((right) => !serverRightsSet.has(right))
      )
        throw new Error("Access link rights must be server rights");
      const created = await auth.createSystemLink(
        [{ scope: "server", rights: uniqueRights }],
        { label: "Server access", maxUses: 1, expiresInMinutes: 15 },
      );
      return `${baseUrl}/join#s=${created.secret}`;
    },
    async close() {
      for (const stop of stopWatching) stop();
      let liveFailure: unknown;
      let liveFailed = false;
      try {
        await live.close();
      } catch (cause) {
        liveFailure = cause;
        liveFailed = true;
      }
      let serverFailure: unknown;
      let serverFailed = false;
      try {
        await closeHttpServer();
      } catch (cause) {
        serverFailure = cause;
        serverFailed = true;
      }
      let authFailure: unknown;
      let authFailed = false;
      try {
        await auth.flush();
      } catch (cause) {
        authFailure = cause;
        authFailed = true;
      }
      if (liveFailed) throw liveFailure;
      if (serverFailed) throw serverFailure;
      if (authFailed) throw authFailure;
    },
  };
}

export function parseCliArgs(args: string[]): {
  config: ServerConfig;
  noticePaths: string[];
  pairRights?: string[];
} {
  const config: ServerConfig = {};
  const libraries: LibraryConfig[] = [];
  let positional: string | undefined;
  let pairRights: string[] | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--pair") {
      pairRights = ["edit", "createSessions"];
    } else if (arg.startsWith("--pair=")) {
      pairRights = arg
        .slice("--pair=".length)
        .split(",")
        .map((right) => right.trim());
      if (
        !pairRights.length ||
        pairRights.some((right) => !right || !serverRightsSet.has(right))
      )
        throw new Error("--pair rights must be admin,edit,createSessions");
    } else if (arg === "--lib") {
      const value = args[++i];
      if (!value) throw new Error("--lib requires name=path");
      const separator = value.indexOf("=");
      if (separator <= 0 || separator === value.length - 1)
        throw new Error("--lib requires name=path");
      libraries.push({
        name: value.slice(0, separator),
        path: resolve(value.slice(separator + 1)),
      });
    } else if (arg === "--port") {
      const value = Number(args[++i]);
      if (!Number.isInteger(value) || value < 0 || value > 65535)
        throw new Error("--port must be between 0 and 65535");
      config.port = value;
    } else if (arg === "--host") {
      const value = args[++i];
      if (!value) throw new Error("--host requires a value");
      config.host = value;
    } else if (arg === "--admin") {
      const value = args[++i];
      if (!value)
        throw new Error("--admin requires a subject (e.g. user:alice)");
      config.admins = [...(config.admins ?? []), value];
    } else if (arg === "--public-url") {
      const value = args[++i];
      if (!value) throw new Error("--public-url requires a URL");
      const normalized = normalizePublicUrl(value);
      if (normalized) config.publicUrl = normalized;
    } else if (arg === "--data") {
      const value = args[++i];
      if (!value) throw new Error("--data requires a path");
      config.dataDir = resolve(value);
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (positional === undefined) {
      if (!arg) throw new Error("Directory path cannot be empty");
      positional = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (positional) {
    const path = resolve(positional);
    const name = basename(path);
    if (!validLibraryName(name))
      throw new Error(`Invalid library name: ${name}`);
    libraries.unshift({ name, path });
  }
  for (const library of libraries)
    if (!validLibraryName(library.name))
      throw new Error(`Invalid library name: ${library.name}`);
  assertUniqueLibraryNames(libraries);
  if (libraries.length) config.libraries = libraries;
  return {
    config,
    noticePaths: libraries.map(({ path }) => path),
    ...(pairRights ? { pairRights } : {}),
  };
}

export function cliUsageText(): string {
  return [
    "Usage: musicociel [directory] [options]",
    "",
    "Options:",
    "  --lib name=path       Add a public library from the command line",
    "  --data path           Set the server data directory",
    "  --host host           Set the bind address",
    "  --port port           Set the listen port",
    "  --public-url url      External base URL for OIDC callbacks and links",
    "  --admin subject       Grant server admin to a subject (repeatable)",
    "  --pair[=rights]       Create a one-use server access link",
    "  -h, --help            Show this help",
    "",
    "Subcommands:",
    "  musicociel users <list|add|passwd|groups|remove>  Manage local accounts",
    "",
    "Without a CLI library, the server starts empty. Add managed libraries in",
    "the web interface; their paths are created under data/libraries/<name>.",
    "Library names use letters, numbers, hyphens, and underscores.",
  ].join("\n");
}

export async function runCli(
  args: string[],
  log: (message: string) => void = console.log,
): Promise<RunningServer> {
  const parsed = parseCliArgs(args);
  parsed.config.dataDir ??= defaultDataDir();
  for (const path of parsed.noticePaths) {
    try {
      const result = await import("node:child_process").then(
        ({ execFileSync }) =>
          execFileSync(
            "git",
            ["-C", path, "rev-parse", "--is-inside-work-tree"],
            { stdio: "ignore" },
          ),
      );
      void result;
    } catch {
      log(`Notice: ${path} is not a git working copy; initializing it.`);
    }
  }
  const running = await startServer(parsed.config);
  const urls = advertisedUrls(running.host, running.port);
  for (const url of urls) log(`Musicociel: ${url}`);
  if (!urls.length)
    log("Phones cannot reach this server from the local network.");
  if (!running.libraries.size)
    log(
      "No libraries configured. Add one from the web interface or use --lib.",
    );
  log(adminAccessMessage(running.host, running.port));
  if (running.bootstrapLink) {
    log(`Initial admin link: ${running.bootstrapLink}`);
    log(
      await QRCode.toString(running.bootstrapLink, {
        type: "terminal",
        small: true,
      }),
    );
  }
  if (parsed.pairRights) {
    const accessUrl = await running.createAccessLink(parsed.pairRights);
    log(`Access link: ${accessUrl}`);
    log(await QRCode.toString(accessUrl, { type: "terminal", small: true }));
  }
  return running;
}
