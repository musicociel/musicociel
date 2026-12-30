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
import {
  AUTH_LOCAL_PASSWORD_ROLE,
  AUTH_METHOD_SCOPE,
  AUTH_OIDC_SIGN_IN_ROLE,
  defaultPasswordPolicy,
  normalizePasswordPolicy,
  isElevatedUser,
  oidcSignInScope,
  deviceSubject,
  userSubject,
  type PasswordPolicy,
  type Principal,
} from "@musicociel/auth";
import {
  createAccountRouteHandler,
  createAccountStore,
  createAuth,
  createOidcManager,
  diffEntityChanges,
  formatEntityJson,
  patFromAuthHeader,
  readJsonEntities,
  sessionTokenFromCookie,
  type AdminFileStore,
  type AuthEngine,
} from "@musicociel/auth/server";
import { createAuthUiHandler } from "@musicociel/auth-ui/server";
import { authUiAssets } from "./auth-ui-assets.js";
import {
  compressContent,
  ConflictError,
  createReadApi,
  DirtyError,
  handleSmartHttp,
  IgnoredPathError,
  IsDirectoryError,
  isGitObjectId,
  negotiateContentEncoding,
  NotFoundError,
  openWorkingCopy,
  ProtectedPathError,
} from "@musicociel/git-server";
import type {
  ContentEncoding,
  WorkingCopy as GitWorkingCopy,
} from "@musicociel/git-server";
import {
  ensureGitattributesLfs,
  formatLfsPointer,
  handleLfsHttp,
  isLfsOid,
  LfsIntegrityError,
  LfsObjectTooLargeError,
  openLfsStore,
  parseLfsPointer,
  type LfsStore,
} from "@musicociel/git-lfs/server";
import { createLiveServer } from "@musicociel/live/server";
import type { LiveRoomSnapshot, LiveServer } from "@musicociel/live/server";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionPlanEntry, SessionState } from "../protocol/index.js";
import {
  archiveLibraryFolder,
  markLibraryFolder,
  renameLibraryFolder,
  restoreLibraryFolders,
} from "./library-folders.js";
import { mergeUiConfig, type ServerUiOverride } from "../protocol/ui-config.js";
import { parseServerUiOverride } from "./ui-yaml.js";
import {
  isInlinePlanEntry,
  isLibraryPlanEntry,
  isSessionPlan,
  isSessionState,
  sessionMaxSlideLines,
} from "../protocol/index.js";
import {
  DISPLAY_GROUP_ROLES,
  LIBRARY_ROLES,
  SERVER_ROLES,
  SESSION_ROLES,
  createMusicocielAuthPolicy,
  displayGroupScope,
  displayScope,
  libraryScope,
  sessionScope,
} from "../protocol/rights.js";
import { serverRightLabel, serverScopeLabel } from "./auth-ui-labels.js";
import { songSlideSections } from "../core/abc-slides.js";
import { parseSong, scanLibrary } from "../core/index.js";
import type { LibraryScan } from "../core/index.js";
import { createGitAdminStore } from "./admin-store.js";
import {
  loadServerConfig,
  normalizePublicUrl,
  type LfsConfig,
  type OidcProviderConfig,
  type PeerConfig,
  type SmtpConfig,
} from "./config.js";
import { createDisplayGroupStore } from "./display-groups.js";
import { createSmtpMailer, mailConfigured, type Mailer } from "./mailer.js";
import {
  createPeerSyncService,
  createPeerAuthenticator,
  peerLibraryVersion,
  type PeerManifest,
  type PeerSyncService,
  type PeerSyncStatus,
} from "./peer.js";
import {
  createPeerLiveClient,
  createPeerLiveHub,
  signLiveSnapshot,
  verifyLiveSnapshot,
  type PeerLiveClient,
  type PeerLiveHub,
} from "./peer-live.js";

export { runUsersCli } from "./users-cli.js";

function musicocielScopeLabel(
  scope: string,
  fallback: string,
  locale: string,
): string {
  return serverScopeLabel(scope, fallback, locale);
}

function musicocielRoleLabel(role: string, locale: string): string {
  return serverRightLabel(role, "", locale);
}

export interface LibraryConfig {
  name: string;
  path: string;
}

interface ManagedLibrary {
  name: string;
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
  uiPath?: string;
  uiOverride?: ServerUiOverride;
  trustProxy?: boolean;
  oidc?: OidcProviderConfig[];
  cookieSecretFile?: string;
  smtp?: SmtpConfig;
  lfs?: LfsConfig;
  allowPublicLibraries?: boolean;
  allowGitAccess?: boolean;
  configPath?: string;
  peer?: PeerConfig;
}

export interface ServerLibraryFile {
  path: string;
  size: number;
  sha256: string;
  lfs?: boolean;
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

const sessionRoles = SESSION_ROLES;
const serverRoles = SERVER_ROLES;
const serverRolesSet = new Set<string>(serverRoles);
const libraryRoles = LIBRARY_ROLES;
const displayGroupRoles = DISPLAY_GROUP_ROLES;

export interface RunningServer {
  readonly server: ServerHandle;
  readonly port: number;
  readonly host: string;
  readonly libraries: ReadonlyMap<string, ServerLibrary>;
  createAccessLink(rights?: string[]): Promise<string>;
  getBootstrapUrl(): Promise<string | undefined>;
  syncPeerNow?(): Promise<PeerSyncStatus>;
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
  const fromEnv = process.env.MUSICOCIEL_DATA?.trim();
  if (fromEnv) return resolve(fromEnv);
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

async function loadManagedLibraries(store: AdminFileStore): Promise<{
  libraries: ManagedLibrary[];
  saved: Map<string, string>;
}> {
  const rawItems = await readJsonEntities<unknown>(store, "libraries");
  const libraries: ManagedLibrary[] = [];
  for (const item of rawItems) {
    if (
      !item ||
      typeof item !== "object" ||
      !("name" in item) ||
      typeof item.name !== "string" ||
      !validLibraryName(item.name) ||
      !("createdAt" in item) ||
      typeof item.createdAt !== "string" ||
      !Number.isFinite(Date.parse(item.createdAt))
    )
      throw new Error("Managed library file contains an invalid library");
    libraries.push({
      name: item.name,
      createdAt: item.createdAt,
    });
  }
  assertUniqueLibraryNames(libraries);
  const saved = new Map(
    libraries.map((lib) => [
      `libraries/${lib.name}.json`,
      formatEntityJson(lib),
    ]),
  );
  return { libraries, saved };
}

async function saveManagedLibraries(
  store: AdminFileStore,
  saved: Map<string, string>,
  libraries: ManagedLibrary[],
): Promise<Map<string, string>> {
  const diff = diffEntityChanges(
    "libraries",
    saved,
    libraries,
    (lib) => lib.name,
  );
  if (diff.changes.length === 0) return saved;
  await store.commit(diff.changes, "Update managed libraries");
  return diff.nextMap;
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

function testAuthNow(config: ServerConfig): (() => number) | undefined {
  if (process.env.NODE_ENV !== "test") return undefined;
  return (config as ServerConfig & { testNow?: () => number }).testNow;
}

function testLiveAccessRefreshInterval(
  config: ServerConfig,
): number | undefined {
  if (process.env.NODE_ENV !== "test") return undefined;
  const interval = (
    config as ServerConfig & { testLiveAccessRefreshIntervalMs?: number }
  ).testLiveAccessRefreshIntervalMs;
  return typeof interval === "number" &&
    Number.isFinite(interval) &&
    interval > 0
    ? interval
    : undefined;
}

function testMailer(config: ServerConfig): Mailer | undefined {
  if (process.env.NODE_ENV !== "test") return undefined;
  return (config as ServerConfig & { testMailer?: Mailer }).testMailer;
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

function hasCrossOriginHost(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  const host = req.headers.host;
  if (!host) return true;
  try {
    return new URL(origin).host.toLowerCase() !== host.toLowerCase();
  } catch {
    return true;
  }
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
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

export function adminAccessMessage(host: string, port: number): string {
  const normalizedHost = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    normalizedHost === "localhost" ||
    normalizedHost === "127.0.0.1" ||
    normalizedHost === "::1" ||
    normalizedHost === "0.0.0.0" ||
    normalizedHost === "::"
  )
    return `Open http://localhost:${port} to manage access, or use --pair.`;
  return `Localhost admin is unavailable on bind ${host}; use --pair=admin to create an admin link.`;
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
    ".abc": "text/plain; charset=utf-8",
    ".nwctxt": "text/plain; charset=utf-8",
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

type StaticContentEncoding = ContentEncoding;

interface StaticFileCacheEntry {
  size: number;
  mtimeMs: number;
  encodings: Partial<Record<StaticContentEncoding, Buffer>>;
}

const staticFileCache = new Map<string, StaticFileCacheEntry>();

function compressibleStaticType(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType.includes("json") ||
    contentType === "image/svg+xml"
  );
}

async function compressStaticFile(
  path: string,
  fileStat: { size: number; mtimeMs: number },
  encoding: StaticContentEncoding,
): Promise<Buffer> {
  const cached = staticFileCache.get(path);
  const current =
    cached?.size === fileStat.size && cached.mtimeMs === fileStat.mtimeMs
      ? cached
      : undefined;
  const hit = current?.encodings[encoding];
  if (hit) return hit;
  const bytes = await readFile(path);
  const compressed = await compressContent(bytes, encoding);
  const latest = staticFileCache.get(path);
  const latestCurrent =
    latest?.size === fileStat.size && latest.mtimeMs === fileStat.mtimeMs
      ? latest
      : undefined;
  staticFileCache.set(path, {
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
    encodings: {
      ...latestCurrent?.encodings,
      [encoding]: compressed,
    },
  });
  return compressed;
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
  let requested: string;
  try {
    requested =
      url.pathname === "/" ? "index.html" : decodedRawPath.replace(/^\/+/, "");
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
    res.writeHead(400).end();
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
    res.writeHead(404).end();
    return;
  }
  try {
    const fileStat = await stat(resolved);
    if (!fileStat.isFile()) throw new Error("Not a file");
    const contentType = mimeType(resolved);
    const encoding =
      fileStat.size >= 512 && compressibleStaticType(contentType)
        ? negotiateContentEncoding(req.headers["accept-encoding"])
        : undefined;
    const bytes = encoding
      ? await compressStaticFile(resolved, fileStat, encoding)
      : await readFile(resolved);
    const immutable = requested.startsWith("_app/immutable/");
    res
      .writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": bytes.byteLength,
        "X-Content-Type-Options": "nosniff",
        Vary: "Accept-Encoding",
        ...(encoding ? { "Content-Encoding": encoding } : {}),
        ...(immutable
          ? { "Cache-Control": "public, max-age=31536000, immutable" }
          : {}),
      })
      .end(bytes);
  } catch {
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
  const authNow = testAuthNow(config);
  const mailEnabled = mailConfigured(config.smtp, config.publicUrl);
  const mailer =
    mailEnabled && config.smtp
      ? (testMailer(config) ?? createSmtpMailer(config.smtp))
      : undefined;
  await mkdir(dataDir, { recursive: true });
  const realDataDir = await realpath(dataDir);
  const cliLibraryConfigs = normalizeCliLibraries(config);
  const adminStore = await createGitAdminStore(realDataDir);
  const initialManaged = await loadManagedLibraries(adminStore);
  let managedLibraries = initialManaged.libraries;
  let savedManagedLibraries = initialManaged.saved;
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
  const cliLibraryNames = new Set(
    cliLibraryConfigs.map(({ name }) => name.toLowerCase()),
  );
  /** A peer can bring a managed library whose name `--lib` already uses here. */
  const hiddenByCliLibrary = (name: string) =>
    (config.peer?.role ?? "standalone") !== "standalone" &&
    cliLibraryNames.has(name.toLowerCase());
  const libraryFolderOptions = {
    isCliLibrary: (name: string) => cliLibraryNames.has(name.toLowerCase()),
    wasRemoved: (name: string) =>
      adminStore.wasDeleted(`libraries/${name}.json`),
  };
  const openedManagedLibraries = managedLibraries.filter(
    ({ name }) => !hiddenByCliLibrary(name),
  );
  const libraryConfigs = [
    ...cliLibraryConfigs,
    ...openedManagedLibraries.map((library) => ({
      name: library.name,
      path: join(realDataDir, "libraries", library.name),
    })),
  ];
  assertUniqueLibraryNames(libraryConfigs);
  const libraryMetadata = new Map<string, LibraryMetadata>();
  for (const library of cliLibraryConfigs)
    libraryMetadata.set(library.name, { source: "cli" });
  for (const library of openedManagedLibraries)
    libraryMetadata.set(library.name, {
      source: "managed",
      createdAt: library.createdAt,
    });
  await restoreLibraryFolders(
    realDataDir,
    managedLibraries,
    libraryFolderOptions,
  );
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
  let serverSettings: {
    allowPublicLibraries: boolean;
    allowGitAccess: boolean;
    passwordPolicy: PasswordPolicy;
  } = {
    allowPublicLibraries: Boolean(config.allowPublicLibraries),
    allowGitAccess: Boolean(config.allowGitAccess),
    passwordPolicy: { ...defaultPasswordPolicy },
  };
  let savedServerSettings: string | undefined;
  const accounts = await createAccountStore(join(dataDir, "auth"), {
    ...(authNow ? { now: authNow } : {}),
    store: adminStore,
    passwordPolicy: () => serverSettings.passwordPolicy,
  });
  const displayGroups = await createDisplayGroupStore(dataDir, {
    store: adminStore,
  });

  const peerConfig: PeerConfig = {
    role: config.peer?.role ?? "standalone",
    id: config.peer?.id ?? "local",
    ...(config.peer?.primaryUrl ? { primaryUrl: config.peer.primaryUrl } : {}),
    ...(config.peer?.token ? { token: config.peer.token } : {}),
    syncIntervalSec: config.peer?.syncIntervalSec ?? 60,
  };
  const authenticatePeer = createPeerAuthenticator(
    config.peer?.peers ?? [],
    peerConfig.id,
  );
  const isLocalPeer = peerConfig.role === "local";
  const isPrimaryPeer = peerConfig.role === "primary";
  const hasPeers = isPrimaryPeer
    ? Boolean(config.peer?.peers?.length)
    : isLocalPeer && Boolean(peerConfig.primaryUrl && peerConfig.token);

  async function reloadServerSettingsFromAdmin(): Promise<void> {
    const raw = await adminStore.read("settings.json");
    savedServerSettings = raw;
    if (raw === undefined) return;
    try {
      const parsed = JSON.parse(raw) as {
        allowPublicLibraries?: boolean;
        allowGitAccess?: boolean;
        passwordPolicy?: Partial<PasswordPolicy>;
      };
      serverSettings = {
        allowPublicLibraries:
          typeof parsed.allowPublicLibraries === "boolean"
            ? parsed.allowPublicLibraries
            : serverSettings.allowPublicLibraries,
        allowGitAccess:
          typeof parsed.allowGitAccess === "boolean"
            ? parsed.allowGitAccess
            : serverSettings.allowGitAccess,
        passwordPolicy: normalizePasswordPolicy({
          ...serverSettings.passwordPolicy,
          ...(parsed.passwordPolicy ?? {}),
        }),
      };
    } catch {
      // Ignore malformed settings file and keep current settings.
    }
  }

  await reloadServerSettingsFromAdmin();
  async function updatePasswordPolicy(
    input: Partial<PasswordPolicy>,
  ): Promise<PasswordPolicy> {
    serverSettings = {
      ...serverSettings,
      passwordPolicy: normalizePasswordPolicy({
        ...serverSettings.passwordPolicy,
        ...input,
      }),
    };
    await saveServerSettings();
    return serverSettings.passwordPolicy;
  }

  async function saveServerSettings(): Promise<void> {
    const content = formatEntityJson(serverSettings);
    await adminStore.commit(
      [{ path: "settings.json", content, previous: savedServerSettings }],
      "Update server settings",
    );
    savedServerSettings = content;
  }

  function pairingDisplayGroupId(extra: unknown): string | undefined {
    if (typeof extra !== "object" || extra === null) return undefined;
    const displayGroupId = (extra as { displayGroupId?: unknown })
      .displayGroupId;
    return typeof displayGroupId === "string" ? displayGroupId : undefined;
  }

  const authRef: { current?: AuthEngine } = {};
  const auth = await createAuth({
    dataDir,
    ...(config.cookieSecretFile
      ? { cookieSecretFile: config.cookieSecretFile }
      : {}),
    store: adminStore,
    oidcProviders: (config.oidc ?? []).map((provider) => provider.id),
    initialAccessLocks: [{ subject: "anonymous" }],
    initialGrants: [
      {
        subject: "user",
        scope: AUTH_METHOD_SCOPE,
        roles: [AUTH_LOCAL_PASSWORD_ROLE],
      },
    ],
    policy: createMusicocielAuthPolicy({
      isPublicLibrariesAllowed: () => serverSettings.allowPublicLibraries,
      isGitAccessAllowed: () => serverSettings.allowGitAccess,
      getDisplayGroupsForRoom: (room) => displayGroups.getGroupsForRoom(room),
      getDisplayClientsForRoom: (room) =>
        displayGroups
          .getGroupsForRoom(room)
          .flatMap((gid) => displayGroups.get(gid)?.displayClientIds ?? []),
      isDisplayGroupMember: (clientId) =>
        displayGroups.groupOfDisplay(clientId) !== undefined,
    }),
    isUserActive: (userId) => {
      const u = accounts.getUser(userId);
      return Boolean(u && !u.disabled);
    },
    isUserPrincipalActive: (principal) => {
      if (!principal.user) return false;
      const u = accounts.getUser(principal.user.id);
      if (!u || u.disabled) return false;
      if (
        principal.user.sessionHash &&
        !accounts.isSessionActive(principal.user.sessionHash)
      ) {
        return false;
      }
      if (principal.patId && !accounts.isPatActive(principal.patId)) {
        return false;
      }
      return true;
    },
    isSecureRequest: (req) => isSecureReq(req),
    ...(authNow ? { now: authNow } : {}),
    resolveUser: async (req) => {
      const pat = patFromAuthHeader(req.headers.authorization);
      if (pat) {
        const resolved = await accounts.resolvePat(pat);
        return resolved?.user;
      }
      const signer = authRef.current?.cookieSigner;
      if (!signer) return undefined;
      const token = sessionTokenFromCookie(req.headers.cookie, signer);
      if (!token) return undefined;
      return accounts.resolveSession(token);
    },
    onAccessChanged: (subject, scope) => {
      if (subject.startsWith("device:") && scope.startsWith("display:")) {
        const clientId = subject.slice("device:".length);
        if (
          !auth.can(
            { device: auth.getDevice(clientId)! },
            displayScope(clientId),
            "output",
          )
        ) {
          void displayGroups.removeDisplay(clientId).catch(() => undefined);
        }
      }
      if (scope.startsWith("session:") && scope.length > "session:".length) {
        void liveServerRef.current?.refreshAccess(
          scope.slice("session:".length),
        );
      } else {
        void liveServerRef.current?.refreshAccess();
      }
    },
    onDeviceChanged: (client) => {
      void liveServerRef.current?.renameParticipant(client.id, client.label);
    },
    validatePairingExtra: (extra) => {
      const displayGroupId = pairingDisplayGroupId(extra);
      if (!displayGroupId) {
        throw Object.assign(new Error("invalid_request"), { status: 400 });
      }
      if (!displayGroups.get(displayGroupId)) {
        throw Object.assign(new Error("not_found"), { status: 404 });
      }
    },
    onDevicePaired: async (client, extra) => {
      const displayGroupId = pairingDisplayGroupId(extra);
      if (!displayGroupId) return;
      if (!displayGroups.get(displayGroupId)) {
        throw Object.assign(new Error("not_found"), { status: 404 });
      }
      await displayGroups.assignDisplay(displayGroupId, client.id);
      await auth.grantSystem(`device:${client.id}`, displayScope(client.id), [
        "output",
      ]);
    },
  });
  authRef.current = auth;

  // Wrap principalOf so PAT requests also carry patId + patScopes on the Principal.
  async function resolveRequestPrincipal(
    req: IncomingMessage,
    tokenFromQuery?: string,
  ): Promise<Principal> {
    if (principalResolver) return principalResolver(req, tokenFromQuery);
    const pat = patFromAuthHeader(req.headers.authorization);
    if (pat) {
      const resolved = await accounts.resolvePat(pat);
      if (!resolved) return {};
      return {
        user: resolved.user,
        patId: resolved.pat.id,
        ...(resolved.pat.scopes ? { patScopes: resolved.pat.scopes } : {}),
      };
    }
    return auth.principalOf(req, tokenFromQuery);
  }

  const oidc = createOidcManager(config.oidc ?? [], {
    signer: auth.cookieSigner,
  });
  function requestOriginOf(req: IncomingMessage): string {
    const proto =
      typeof req.headers["x-forwarded-proto"] === "string"
        ? req.headers["x-forwarded-proto"].split(",")[0]?.trim()
        : (req.socket as { encrypted?: boolean }).encrypted
          ? "https"
          : "http";
    const hostHeader = req.headers.host ?? `localhost:${serverPort}`;
    return `${proto}://${hostHeader}`;
  }
  function baseUrlOf(req: IncomingMessage): string {
    if (config.publicUrl) return config.publicUrl.replace(/(?<!\/)\/+$/u, "");
    return requestOriginOf(req);
  }
  function isSecureReq(req: IncomingMessage): boolean {
    if (config.publicUrl?.startsWith("https://")) return true;
    const proto = req.headers["x-forwarded-proto"];
    if (typeof proto === "string" && proto.split(",")[0]?.trim() === "https")
      return true;
    return Boolean((req.socket as { encrypted?: boolean }).encrypted);
  }
  function clientAddress(req: IncomingMessage): string {
    const forwardedFor = req.headers["x-forwarded-for"];
    if (config.trustProxy && forwardedFor) {
      const value = Array.isArray(forwardedFor)
        ? forwardedFor.join(",")
        : forwardedFor;
      const address = value.split(",").at(-1)?.trim();
      if (address) return address;
    }
    return req.socket.remoteAddress ?? "unknown";
  }
  function resolveMusicocielJoinRedirect(input: {
    kind: "invite" | "pass" | "device";
    grants?: Array<{ scope: string; roles: string[] }>;
    deviceId?: string;
    params?: Record<string, string>;
  }): string {
    if (
      input.kind === "device" &&
      input.deviceId &&
      displayGroups
        .list()
        .some((group) => group.displayClientIds.includes(input.deviceId!))
    ) {
      return "/#/display";
    }
    const sessionGrant = input.grants?.find((grant) =>
      grant.scope.startsWith("session:"),
    );
    if (sessionGrant) {
      const target = `/#/session/${encodeURIComponent(sessionGrant.scope.slice("session:".length))}`;
      const display = input.params?.display;
      return display
        ? `${target}#display=${encodeURIComponent(display)}`
        : target;
    }
    return "/";
  }

  const handleAccountRoutes = createAccountRouteHandler({
    auth,
    accounts,
    oidc,
    appName: "Musicociel",
    ...(config.publicUrl ? { publicUrl: config.publicUrl } : {}),
    ...(mailer ? { mailer } : {}),
    ...(authNow ? { now: authNow } : {}),
    clientAddress,
    resolveJoinRedirect: resolveMusicocielJoinRedirect,
    onSessionChange: () => {
      void liveServerRef.current?.refreshAccess();
    },
    baseUrlOf,
    isSecureRequest: isSecureReq,
    writeJson,
  });

  const handleAuthUi = createAuthUiHandler({
    auth,
    oidc,
    branding: {
      name: "Musicociel",
      homeUrl: "/",
      themeStorageKey: "musicociel.theme",
      localeStorageKey: "PARAGLIDE_LOCALE",
    },
    passwordResetAvailable: Boolean(mailer),
    passwordPolicy: () => serverSettings.passwordPolicy,
    updatePasswordPolicy,
    locales: ["en", "fr"],
    defaultLocale: "en",
    assets: authUiAssets(),
    scopeCatalog: (_principal, locale) => [
      { scope: "server", label: musicocielScopeLabel("server", "", locale) },
      { scope: "auth", label: musicocielScopeLabel("auth", "", locale) },
      ...oidc.listProviders().map((provider) => ({
        scope: oidcSignInScope(provider.id),
        label: musicocielScopeLabel(
          oidcSignInScope(provider.id),
          provider.name,
          locale,
        ),
      })),
      ...[...libraries.keys()].map((name) => ({
        scope: libraryScope(name),
        label: musicocielScopeLabel(libraryScope(name), name, locale),
      })),
      ...live
        .listRooms(() => true)
        .map((room) => ({
          scope: sessionScope(room.id),
          label: musicocielScopeLabel(
            sessionScope(room.id),
            room.title ?? room.id,
            locale,
          ),
        })),
      ...displayGroups.list().map((group) => ({
        scope: displayGroupScope(group.id),
        label: musicocielScopeLabel(
          displayGroupScope(group.id),
          group.name,
          locale,
        ),
      })),
      ...auth.listDevicesAsSystem().map((device) => ({
        scope: displayScope(device.id),
        label: musicocielScopeLabel(
          displayScope(device.id),
          device.label,
          locale,
        ),
      })),
    ],
    formatScope: (scope, locale) =>
      musicocielScopeLabel(scope, scope.split(":").slice(1).join(":"), locale),
    formatRole: (_scope, role, locale) => musicocielRoleLabel(role, locale),
    resolveJoinRedirect: resolveMusicocielJoinRedirect,
  });

  function anonymousLibraryViewer(name: string): boolean {
    const metadata = libraryMetadata.get(name);
    return (
      metadata?.source === "cli" || auth.can({}, libraryScope(name), "viewer")
    );
  }

  function libraryRightsFor(
    principal: Principal,
    name: string,
  ): {
    viewer: boolean;
    editor: boolean;
    owner: boolean;
    git_pull: boolean;
    git_push: boolean;
    git_push_force: boolean;
    view: boolean;
    edit: boolean;
    admin: boolean;
  } {
    const metadata = libraryMetadata.get(name);
    if (!metadata) {
      return {
        viewer: false,
        editor: false,
        owner: false,
        git_pull: false,
        git_push: false,
        git_push_force: false,
        view: false,
        edit: false,
        admin: false,
      };
    }
    const scope = libraryScope(name);
    const viewer =
      metadata.source === "cli" || auth.can(principal, scope, "viewer");
    const editor = auth.can(principal, scope, "editor");
    const owner = auth.can(principal, scope, "owner");
    const git_pull = auth.can(principal, scope, "git_pull");
    const git_push = auth.can(principal, scope, "git_push");
    const git_push_force = auth.can(principal, scope, "git_push_force");
    return {
      viewer,
      editor,
      owner,
      git_pull,
      git_push,
      git_push_force,
      view: viewer,
      edit: editor,
      admin: owner,
    };
  }
  function writeElevationRequired(
    res: ServerResponse,
    principal: Principal,
  ): boolean {
    if (!principal.user || isElevatedUser(principal.user)) return false;
    writeJson(res, 403, { error: "elevation_required" });
    return true;
  }

  function apiCommitAuthor(principal: Principal): {
    name: string;
    email: string;
  } {
    if (principal.user) {
      const name =
        principal.user.name.replace(/[<>\p{Cc}]/gu, "").trim() ||
        principal.user.localUsername ||
        `User ${principal.user.id.slice(0, 8)}`;
      const email =
        (principal.user.emailVerified === true
          ? principal.user.email?.replace(/[<>\p{Cc}]/gu, "").trim()
          : undefined) || `${principal.user.id}@musicociel.invalid`;
      return { name, email };
    }
    if (principal.device) {
      const name =
        principal.device.label.replace(/[<>\p{Cc}]/gu, "").trim() ||
        `Client ${principal.device.code}`;
      return { name, email: `${principal.device.id}@musicociel.invalid` };
    }
    return { name: "Musicociel", email: "musicociel@musicociel.invalid" };
  }
  const lfsStores = new Map<string, Promise<LfsStore>>();
  function lfsStoreFor(libraryName: string): Promise<LfsStore> {
    let store = lfsStores.get(libraryName);
    if (!store) {
      store = openLfsStore(join(dataDir, "lfs", libraryName), {
        ...(config.lfs?.maxObjectBytes !== undefined
          ? { maxObjectBytes: config.lfs.maxObjectBytes }
          : {}),
      });
      lfsStores.set(libraryName, store);
    }
    return store;
  }
  const libraries = new Map<string, GitWorkingCopy>();
  const openedLibraries = await Promise.all(
    libraryConfigs.map(async (library) => {
      const createdAt = libraryMetadata.get(library.name)?.createdAt;
      const options = createdAt
        ? { init: true, standalone: true, parseLfsPointer }
        : { init: true, parseLfsPointer };
      const workingCopy = await openWorkingCopy(library.path, options);
      if (createdAt) await markLibraryFolder(library.path, createdAt);
      return [library.name, workingCopy] as const;
    }),
  );
  for (const [name, workingCopy] of openedLibraries)
    libraries.set(name, workingCopy);
  const readApi = createReadApi(
    libraries,
    async (req, name, route, path, commit) => {
      const principal = await resolveRequestPrincipal(req);
      if (libraryRightsFor(principal, name).viewer) return true;
      if (principal.patId !== undefined) return false;
      if (route !== "at" || !path || !commit) return false;
      return Boolean(
        liveServerRef.current
          ?.listRooms()
          .some(
            (room) =>
              auth.can(principal, sessionScope(room.id), "follower") &&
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
    {
      parseLfsPointer,
      serveLfsObject: async (libraryName, oid, req, res, opts) => {
        const store = await lfsStoreFor(libraryName);
        return store.serveObject(oid, req, res, opts);
      },
    },
  );
  const sessionSectionCounts = new Map<string, number>();
  const sessionSectionsCache = new Map<
    string,
    ReturnType<typeof songSlideSections>
  >();
  const sessionSectionsKey = (entry: SessionPlanEntry, maxLines: number) =>
    `${entry.library ?? ""}\0${entry.commit ?? ""}\0${entry.path ?? ""}\0${maxLines}`;
  async function loadSessionSections(
    entry: SessionPlanEntry,
    maxLines: number,
  ): Promise<ReturnType<typeof songSlideSections> | undefined> {
    if (isInlinePlanEntry(entry)) {
      try {
        return songSlideSections(
          parseSong("", entry.leadsheet.content, entry.leadsheet.type),
          { maxLines },
        );
      } catch {
        return [];
      }
    }
    if (!isLibraryPlanEntry(entry)) return undefined;
    const key = sessionSectionsKey(entry, maxLines);
    const count = sessionSectionCounts.get(key);
    const cached = sessionSectionsCache.get(key);
    if (count !== undefined && cached) return cached;
    const library = libraries.get(entry.library);
    if (!library) return undefined;
    try {
      const source = await library.readFile(entry.path, entry.commit);
      let songSections: ReturnType<typeof songSlideSections>;
      try {
        songSections = songSlideSections(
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
  let peerSync: PeerSyncService | undefined;
  let peerLiveHub: PeerLiveHub | undefined;
  let peerLiveClient: PeerLiveClient | undefined;

  const live = await createLiveServer({
    dataDir,
    // Without peers, no other server can reopen a session.
    ...(hasPeers
      ? {
          signSnapshot: (part, value) =>
            signLiveSnapshot(auth.cookieSigner, part, value),
          verifySnapshot: (part, token) =>
            verifyLiveSnapshot(auth.cookieSigner, part, token),
        }
      : {}),
    onRoomChanged: (snapshot) => {
      peerLiveHub?.broadcastSnapshot(snapshot);
      peerLiveClient?.sendSnapshot(snapshot);
    },
    onRoomEnded: (roomId) => {
      peerLiveHub?.broadcastEnd(roomId);
      peerLiveClient?.sendEnd(roomId);
    },
    canCreate: (principalValue) => {
      const principal = principalValue as Principal;
      if (principal.patId !== undefined) return false;
      return auth.can(principal, "server", "createSessions");
    },
    authorize: (principalValue, roomId, action) => {
      const principal = principalValue as Principal;
      if (principal.patId !== undefined) return false;
      const scope = sessionScope(roomId);
      if (action === "join") return auth.can(principal, scope, "follower");
      if (action === "listParticipants")
        return auth.can(principal, scope, "host");
      if (action === "setPlan") return auth.can(principal, scope, "host");
      if (action === "end") return auth.can(principal, scope, "host");
      const required = [
        ...(Object.hasOwn(action.patch, "entry") ? ["operator"] : []),
        ...(Object.hasOwn(action.patch, "slide") ? ["operator"] : []),
        ...(Object.hasOwn(action.patch, "maxSlideLines") ? ["host"] : []),
      ];
      return (
        required.length > 0 &&
        required.every((role) => auth.can(principal, scope, role))
      );
    },
    participantOf: (principalValue) => {
      const principal = principalValue as Principal;
      if (principal.user) {
        return {
          id: userSubject(principal.user.id),
          name: principal.user.name,
        };
      }
      if (principal.device) {
        const c = auth.getDevice(principal.device.id) ?? principal.device;
        return { id: deviceSubject(c.id), name: c.label };
      }
      return { id: "guest", name: "Guest" };
    },
    onCreate: async (principalValue, roomId) => {
      const principal = principalValue as Principal;
      const subject = principal.user
        ? userSubject(principal.user.id)
        : principal.device
          ? deviceSubject(principal.device.id)
          : undefined;
      if (subject) {
        await auth.grantSystem(subject, sessionScope(roomId), ["host"]);
      }
    },
    onEnd: async (_principal, roomId) => {
      displayGroups.clearRoom(roomId);
      await auth.removeScope(sessionScope(roomId));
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
      const changedLibraryEntries = changedEntries.filter(isLibraryPlanEntry);
      if (context?.principal !== undefined) {
        if (
          changedLibraryEntries.some(
            (entry) =>
              !libraryRightsFor(context.principal as Principal, entry.library)
                .view,
          )
        )
          return false;
      }
      for (const entry of changedLibraryEntries) {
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
              ? songSections.findIndex((section) => {
                  if (
                    previousSection.abcLineStart !== undefined ||
                    section.abcLineStart !== undefined
                  )
                    return (
                      previousSection.abcLineStart !== undefined &&
                      section.abcLineStart !== undefined &&
                      section.abcLineStart <= previousSection.abcLineStart &&
                      (section.abcLineEnd ?? section.abcLineStart) >=
                        previousSection.abcLineStart
                    );
                  return (
                    section.startLine <= previousSection.startLine &&
                    section.endLine >= previousSection.startLine
                  );
                })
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
    principalOf: (req) =>
      resolveRequestPrincipal(req, webSocketBearerToken(req)),
  });
  liveServerRef.current = live;
  try {
    await live.ready;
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
          if (!isLibraryPlanEntry(entry) || entry.library !== name)
            return undefined;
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
  const announcedCommits = new Map<string, string>();
  /** Tells the other servers to sync right away. */
  function announceLibraryChange(name: string, commit: string): void {
    if (announcedCommits.get(name) === commit) return;
    announcedCommits.set(name, commit);
    peerSync?.scheduleSync();
    peerLiveHub?.broadcastSyncHint("library", name);
  }

  function scheduleLibraryRefresh(name: string, commit: string): Promise<void> {
    announceLibraryChange(name, commit);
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
    const watcherResults = await Promise.allSettled(
      [...libraries].map(async ([name, library]) => {
        const stop = await library.watch((commit) => {
          void scheduleLibraryRefresh(name, commit).catch(() => undefined);
        });
        return [name, stop] as const;
      }),
    );
    for (const result of watcherResults)
      if (result.status === "fulfilled") {
        stopWatching.push(result.value[1]);
        stopWatchingByLibrary.set(result.value[0], result.value[1]);
      }
    const watcherFailure = watcherResults.find(
      (result) => result.status === "rejected",
    );
    if (watcherFailure?.status === "rejected") throw watcherFailure.reason;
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
  function stopWatchingLibrary(name: string): void {
    const stop = stopWatchingByLibrary.get(name);
    if (!stop) return;
    stop();
    stopWatchingByLibrary.delete(name);
    const index = stopWatching.indexOf(stop);
    if (index >= 0) stopWatching.splice(index, 1);
  }
  /** Opens, renames or archives managed libraries to match the admin repository. */
  async function reconcileManagedLibraries(): Promise<void> {
    const loaded = await loadManagedLibraries(adminStore);
    managedLibraries = loaded.libraries;
    savedManagedLibraries = loaded.saved;
    const librariesRoot = join(realDataDir, "libraries");
    const moved: { from: string; to?: string }[] = [];
    for (const [name, meta] of [...libraryMetadata]) {
      if (meta.source !== "managed") continue;
      // The creation date identifies a library: a sync can rename it, or
      // replace it by another library of the same name.
      const current = managedLibraries.find(
        (library) => library.createdAt === meta.createdAt,
      );
      if (current?.name === name) continue;
      stopWatchingLibrary(name);
      libraries.delete(name);
      libraryMetadata.delete(name);
      lfsStores.delete(name);
      moved.push({ from: name, ...(current ? { to: current.name } : {}) });
    }
    for (const { from, to } of moved) {
      if (!to) {
        await archiveLibraryFolder(realDataDir, from);
        continue;
      }
      lfsStores.delete(to);
      await renameLibraryFolder(realDataDir, from, to, libraryFolderOptions);
    }
    await restoreLibraryFolders(
      realDataDir,
      managedLibraries,
      libraryFolderOptions,
    );
    for (const { name, createdAt } of managedLibraries) {
      if (hiddenByCliLibrary(name)) continue;
      if (!libraries.has(name)) {
        const path = join(librariesRoot, name);
        const library = await openWorkingCopy(path, {
          init: true,
          standalone: true,
          parseLfsPointer,
        });
        await markLibraryFolder(path, createdAt);
        const stop = await library.watch((commit) => {
          void scheduleLibraryRefresh(name, commit).catch(() => undefined);
        });
        stopWatching.push(stop);
        stopWatchingByLibrary.set(name, stop);
        libraries.set(name, library);
        void scheduleLibraryRefresh(name, await library.head()).catch(
          () => undefined,
        );
      }
      libraryMetadata.set(name, {
        source: "managed",
        createdAt,
      });
    }
  }

  /** Git syncs whole repositories: a library in a subfolder would leak the rest. */
  function peerSyncedLibrary(name: string): GitWorkingCopy | undefined {
    const library = libraries.get(name);
    return library?.prefix ? undefined : library;
  }

  let appliedAdminHead = await adminStore.head();
  /** Reloads everything kept in memory when the admin repository has changed. */
  async function applyAdminChanges(): Promise<void> {
    await withLibraryMutationLock(async () => {
      const head = await adminStore.head();
      if (head === appliedAdminHead) return;
      await Promise.all([
        accounts.reload(),
        displayGroups.reload(),
        reloadServerSettingsFromAdmin(),
      ]);
      await auth.reload();
      await reconcileManagedLibraries();
      // Not the current head: a push received meanwhile is not loaded yet.
      appliedAdminHead = head;
    });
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
      hasCrossOriginHost(req)
    ) {
      writeJson(res, 403, { error: "forbidden" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/git/")) {
      const rest = url.pathname.slice("/git/".length);
      const slashIdx = rest.indexOf("/");
      if (slashIdx <= 0) {
        writeJson(res, 404, { error: "not_found" });
        return;
      }
      let rawName: string;
      try {
        rawName = decodeURIComponent(rest.slice(0, slashIdx));
      } catch {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const libName = rawName.endsWith(".git")
        ? rawName.slice(0, -".git".length)
        : rawName;
      const subPath = rest.slice(slashIdx + 1);
      if (subPath.startsWith("info/lfs/")) {
        let principal: Principal = {};
        if (req.headers.authorization !== undefined) {
          const pat = patFromAuthHeader(req.headers.authorization);
          const resolved = pat ? await accounts.resolvePat(pat) : undefined;
          if (!resolved) {
            res.writeHead(401, {
              "WWW-Authenticate": 'Basic realm="Musicociel"',
            });
            res.end("Unauthorized");
            return;
          }
          principal = {
            user: resolved.user,
            patId: resolved.pat.id,
            ...(resolved.pat.scopes ? { patScopes: resolved.pat.scopes } : {}),
          };
        }
        const library = libraries.get(libName);
        if (!library) {
          if (!principal.user) {
            res.writeHead(401, {
              "WWW-Authenticate": 'Basic realm="Musicociel"',
            });
            res.end("Unauthorized");
            return;
          }
          res.writeHead(404).end("Repository not found");
          return;
        }
        const canDownload = auth.can(
          principal,
          libraryScope(libName),
          "git_pull",
        );
        const canUpload = auth.can(
          principal,
          libraryScope(libName),
          "git_push",
        );
        const store = await lfsStoreFor(libName);
        const handled = await handleLfsHttp(store, req, res, {
          subPath: subPath.slice("info/lfs/".length),
          baseUrl: `${baseUrlOf(req)}/git/${encodeURIComponent(rawName)}/info/lfs`,
          canDownload,
          canUpload,
          unauthorizedOnDenied: !principal.user,
          onUploadComplete: () => {
            peerSync?.notifyLocalLfsUpload(libName);
            peerLiveHub?.broadcastSyncHint("library", libName);
          },
        });
        if (!handled) res.writeHead(404).end("Not found");
        return;
      }
      const service =
        req.method === "GET" && subPath === "info/refs"
          ? url.searchParams.get("service")
          : req.method === "POST" &&
              (subPath === "git-upload-pack" || subPath === "git-receive-pack")
            ? subPath
            : undefined;
      if (service !== "git-upload-pack" && service !== "git-receive-pack") {
        if (req.method === "GET" && subPath === "info/refs") {
          res.writeHead(400).end("Unsupported git service");
          return;
        }
        res.writeHead(404).end("Not found");
        return;
      }
      const requiredRole =
        service === "git-receive-pack" ? "git_push" : "git_pull";
      let principal: Principal = {};
      if (req.headers.authorization !== undefined) {
        const pat = patFromAuthHeader(req.headers.authorization);
        const resolved = pat ? await accounts.resolvePat(pat) : undefined;
        if (!resolved) {
          res.writeHead(401, {
            "WWW-Authenticate": 'Basic realm="Musicociel"',
          });
          res.end("Unauthorized");
          return;
        }
        principal = {
          user: resolved.user,
          patId: resolved.pat.id,
          ...(resolved.pat.scopes ? { patScopes: resolved.pat.scopes } : {}),
        };
      }
      const library = libraries.get(libName);
      if (
        !library ||
        !auth.can(principal, libraryScope(libName), requiredRole)
      ) {
        if (!principal.user) {
          res.writeHead(401, {
            "WWW-Authenticate": 'Basic realm="Musicociel"',
          });
          res.end("Unauthorized");
          return;
        }
        if (!library) {
          res.writeHead(404).end("Repository not found");
          return;
        }
        res.writeHead(403).end("Forbidden");
        return;
      }
      const canForcePush =
        service === "git-receive-pack" &&
        auth.can(principal, libraryScope(libName), "git_push_force");
      const handled = await handleSmartHttp(library.dir, req, res, {
        subPath,
        allowPush: service === "git-receive-pack",
        allowForcePush: canForcePush,
        onPushComplete: async () => {
          const head = await library.head();
          await scheduleLibraryRefresh(libName, head);
        },
      });
      if (!handled) res.writeHead(404).end("Not found");
      return;
    }
    if (url.pathname === "/api/peer/status" && req.method === "GET") {
      const principal = await resolveRequestPrincipal(req);
      if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      writeJson(
        res,
        200,
        peerSync?.getStatus() ?? {
          role: peerConfig.role,
          id: peerConfig.id ?? peerConfig.role,
          connected: isPrimaryPeer,
          conflicts: [],
        },
      );
      return;
    }
    if (url.pathname.startsWith("/api/peer/")) {
      if (!isPrimaryPeer) {
        writeJson(res, 404, { error: "not_found" });
        return;
      }
      const peerId = authenticatePeer(req);
      if (typeof peerId === "number") {
        writeJson(res, peerId, {
          error: peerId === 403 ? "forbidden" : "unauthorized",
        });
        return;
      }
      if (url.pathname === "/api/peer/manifest" && req.method === "GET") {
        await applyAdminChanges();
        const adminHead = await adminStore.head();
        const libEntries: PeerManifest["libraries"] = [];
        for (const name of libraries.keys()) {
          const lib = peerSyncedLibrary(name);
          if (!lib) continue;
          const metadata = libraryMetadata.get(name);
          libEntries.push({
            name,
            head: await lib.head(),
            ...(metadata?.createdAt ? { createdAt: metadata.createdAt } : {}),
          });
        }
        writeJson(res, 200, { adminHead, libraries: libEntries });
        return;
      }
      if (url.pathname.startsWith("/api/peer/git/admin/")) {
        const subPath = url.pathname.slice("/api/peer/git/admin/".length);
        const handled = await handleSmartHttp(adminStore.dir, req, res, {
          subPath,
          allowPush: true,
          onPushComplete: async () => {
            await applyAdminChanges();
            peerLiveHub?.broadcastSyncHint("admin");
          },
        });
        if (!handled) writeJson(res, 404, { error: "not_found" });
        return;
      }
      const libGitMatch =
        /^\/api\/peer\/git\/libraries\/([^/]+)\/([^/]+)\/(.+)$/u.exec(
          url.pathname,
        );
      if (libGitMatch) {
        const libName = decodeURIComponent(libGitMatch[1] ?? "");
        const version = decodeURIComponent(libGitMatch[2] ?? "");
        const subPath = libGitMatch[3] ?? "";
        const library = peerSyncedLibrary(libName);
        // The library may have been replaced since the peer read the manifest.
        if (
          !library ||
          version !== peerLibraryVersion(libraryMetadata.get(libName) ?? {})
        ) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        if (subPath.startsWith("info/lfs/")) {
          const store = await lfsStoreFor(libName);
          const handled = await handleLfsHttp(store, req, res, {
            subPath: subPath.slice("info/lfs/".length),
            baseUrl: `${requestOriginOf(req)}/api/peer/git/libraries/${encodeURIComponent(libName)}/${encodeURIComponent(version)}/info/lfs`,
            canDownload: true,
            canUpload: true,
            onUploadComplete: () => {
              peerLiveHub?.broadcastSyncHint("library", libName);
            },
          });
          if (!handled) writeJson(res, 404, { error: "not_found" });
          return;
        }
        const handled = await handleSmartHttp(library.dir, req, res, {
          subPath,
          allowPush: true,
          onPushComplete: async () => {
            const head = await library.head();
            await scheduleLibraryRefresh(libName, head);
          },
        });
        if (!handled) writeJson(res, 404, { error: "not_found" });
        return;
      }
      writeJson(res, 404, { error: "not_found" });
      return;
    }
    if (
      url.pathname.startsWith("/api/auth/") ||
      url.pathname.startsWith("/auth/")
    ) {
      const principal = await resolveRequestPrincipal(req);
      if (url.pathname === "/api/auth/settings" && req.method === "GET") {
        writeJson(res, 200, serverSettings);
        return;
      }
      if (url.pathname === "/api/auth/settings" && req.method === "PATCH") {
        if (writeElevationRequired(res, principal)) return;
        if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
        const payload = await requestObject(req);
        const hasPublic =
          payload && typeof payload.allowPublicLibraries === "boolean";
        const hasGit = payload && typeof payload.allowGitAccess === "boolean";
        const hasPasswordPolicy =
          payload &&
          typeof payload.passwordPolicy === "object" &&
          payload.passwordPolicy !== null &&
          !Array.isArray(payload.passwordPolicy);
        if (!hasPublic && !hasGit && !hasPasswordPolicy) {
          writeJson(res, 400, { error: "invalid_request" });
          return;
        }
        serverSettings = {
          allowPublicLibraries: hasPublic
            ? (payload.allowPublicLibraries as boolean)
            : serverSettings.allowPublicLibraries,
          allowGitAccess: hasGit
            ? (payload.allowGitAccess as boolean)
            : serverSettings.allowGitAccess,
          passwordPolicy: serverSettings.passwordPolicy,
        };
        if (hasPasswordPolicy) {
          await updatePasswordPolicy(
            payload.passwordPolicy as Partial<PasswordPolicy>,
          );
        } else {
          await saveServerSettings();
        }
        writeJson(res, 200, serverSettings);
        return;
      }
      if (await handleAuthUi(req, res, url, principal)) return;
      if (await handleAccountRoutes(req, res, url, principal)) return;
      if (await auth.handle(req, res, principal)) return;
      writeJson(res, 404, { error: "not_found" });
      return;
    }
    if (url.pathname === "/ui.json" && req.method === "GET") {
      const uiConfig = mergeUiConfig(
        {
          libraries: {
            index: "/api/libraries",
            base: "/api/libraries/",
          },
          features: {
            account: true,
            sessions: { urls: advertisedUrls(host, serverPort) },
            localFiles: true,
            browserLibraries: true,
            localSessions: true,
          },
        },
        config.uiOverride ?? {},
      );
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(uiConfig));
      return;
    }
    if (url.pathname === "/api/config" && req.method === "GET") {
      const principal = await resolveRequestPrincipal(req);
      const rights = {
        server: serverRoles.filter((role) =>
          auth.can(principal, "server", role),
        ),
        libraries: Object.fromEntries(
          [...libraries.keys()]
            .filter((name) => libraryRightsFor(principal, name).viewer)
            .map((name) => [
              name,
              libraryRoles.filter(
                (role) => libraryRightsFor(principal, name)[role],
              ),
            ]),
        ),
        displayGroups: Object.fromEntries(
          displayGroups
            .list()
            .filter((g) => auth.can(principal, displayGroupScope(g.id), "cast"))
            .map((g) => [
              g.id,
              displayGroupRoles.filter((role) =>
                auth.can(principal, displayGroupScope(g.id), role),
              ),
            ]),
        ),
      };
      const isAdmin = auth.isAdmin(principal);
      const canManageAccess =
        (auth.isAuthActor(principal) && isAdmin) ||
        [...libraries.keys()].some((name) =>
          auth.can(principal, libraryScope(name), "owner"),
        ) ||
        live
          .listRooms(() => true)
          .some((room) => auth.can(principal, sessionScope(room.id), "host"));
      const publicUser = principal.user
        ? (({ sessionHash: _sessionHash, ...rest }) => rest)(principal.user)
        : undefined;
      writeJson(res, 200, {
        ...(publicUser ? { user: publicUser } : {}),
        ...(principal.device ? { device: principal.device } : {}),
        ...(principal.passes ? { passes: principal.passes } : {}),
        hasLocalUsers: accounts.hasLocalUsers(),
        mail: mailEnabled,
        oidcProviders: oidc.listProviders().map((provider) => ({
          ...provider,
          signInAllowed: principal.user
            ? auth.can(
                { user: principal.user },
                oidcSignInScope(provider.id),
                AUTH_OIDC_SIGN_IN_ROLE,
              )
            : false,
        })),
        allowPublicLibraries: serverSettings.allowPublicLibraries,
        allowGitAccess: serverSettings.allowGitAccess,
        needsBootstrap: !auth.hasAnyAdminUser(),
        isAdmin,
        superuser: isAdmin,
        canManageAccess,
        rights,
      });
      return;
    }
    // --- Display Groups & Casting ---
    function prepareDisplayGroupAccessRefresh(
      displayClientIds: string[],
      groupId?: string,
    ): () => void {
      const rooms = new Set<string>();
      const clientIds = new Set(displayClientIds);
      if (groupId) {
        const room = displayGroups.getCastRoom(groupId);
        if (room) rooms.add(room);
        for (const clientId of displayGroups.get(groupId)?.displayClientIds ??
          []) {
          clientIds.add(clientId);
        }
      }
      for (const clientId of clientIds) {
        const room = displayGroups.getCastRoomForDisplay(clientId);
        if (room) rooms.add(room);
      }
      return () => {
        for (const clientId of clientIds) {
          void live.refreshAccess(undefined, clientId);
        }
        for (const room of rooms) void live.refreshAccess(room);
      };
    }

    if (url.pathname === "/api/display-groups" && req.method === "GET") {
      const principal = await resolveRequestPrincipal(req);
      if (!auth.isAuthActor(principal)) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      const rooms = new Map(live.listRooms().map((room) => [room.id, room]));
      const visible = displayGroups
        .list()
        .filter((g) => auth.can(principal, displayGroupScope(g.id), "cast"));
      writeJson(
        res,
        200,
        visible.map((g) => {
          const roomId = displayGroups.getCastRoom(g.id);
          const room = roomId ? rooms.get(roomId) : undefined;
          const memberDisplays = g.displayClientIds
            .map((cid) => auth.getDevice(cid))
            .filter((c): c is NonNullable<typeof c> => Boolean(c))
            .map((c) => ({
              id: c.id,
              code: c.code,
              label: c.label,
              mode: displays.modes[c.id] ?? "projector",
            }));
          return {
            id: g.id,
            name: g.name,
            displays: memberDisplays,
            displayClientIds: g.displayClientIds,
            ...(roomId && room
              ? {
                  room: roomId,
                  ...(room.title ? { sessionTitle: room.title } : {}),
                  sessionCreated: room.created,
                }
              : {}),
          };
        }),
      );
      return;
    }
    if (url.pathname === "/api/display-groups" && req.method === "POST") {
      const principal = await resolveRequestPrincipal(req);
      if (writeElevationRequired(res, principal)) return;
      if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      const payload = await requestObject(req);
      if (
        !payload ||
        typeof payload.name !== "string" ||
        !payload.name.trim()
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const ids = Array.isArray(payload.displayClientIds)
        ? payload.displayClientIds.filter(
            (id): id is string => typeof id === "string",
          )
        : [];
      const refreshAccess = prepareDisplayGroupAccessRefresh(ids);
      const created = await displayGroups.create(payload.name, ids);
      refreshAccess();
      writeJson(res, 201, { displayGroup: created });
      return;
    }
    const dgMatch = /^\/api\/display-groups\/([^/]+)(\/session)?$/u.exec(
      url.pathname,
    );
    if (dgMatch) {
      const groupId = decodeURIComponent(dgMatch[1]!);
      const isSessionSubroute = Boolean(dgMatch[2]);
      const principal = await resolveRequestPrincipal(req);
      if (isSessionSubroute && req.method === "PUT") {
        if (!auth.isAuthActor(principal)) {
          writeJson(res, 403, { error: "pat_auth_mutation_forbidden" });
          return;
        }
        const group = displayGroups.get(groupId);
        if (!group) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        const payload = await requestObject(req);
        if (
          !payload ||
          (payload.room !== null && typeof payload.room !== "string")
        ) {
          writeJson(res, 400, { error: "invalid_request" });
          return;
        }
        const canCast = auth.can(principal, displayGroupScope(groupId), "cast");
        const oldRoom = displayGroups.getCastRoom(groupId);
        if (payload.room === null) {
          const canUncast =
            canCast ||
            (oldRoom !== undefined &&
              auth.can(principal, sessionScope(oldRoom), "host"));
          if (!canUncast) {
            writeJson(res, 403, { error: "forbidden" });
            return;
          }
          displayGroups.setCastRoom(groupId, undefined);
          if (oldRoom) void live.refreshAccess(oldRoom);
          writeJson(res, 200, { id: groupId, room: null });
          return;
        }
        const roomId = payload.room;
        const room = live.listRooms().find((r) => r.id === roomId);
        if (!room) {
          writeJson(res, 404, { error: "session_not_found" });
          return;
        }
        if (!canCast || !auth.can(principal, sessionScope(roomId), "host")) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
        displayGroups.setCastRoom(groupId, roomId);
        if (oldRoom && oldRoom !== roomId) void live.refreshAccess(oldRoom);
        void live.refreshAccess(roomId);
        writeJson(res, 200, { id: groupId, room: roomId });
        return;
      }
      if (!isSessionSubroute && req.method === "PATCH") {
        if (writeElevationRequired(res, principal)) return;
        if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
        const payload = await requestObject(req);
        if (!payload) {
          writeJson(res, 400, { error: "invalid_request" });
          return;
        }
        const displayClientIds = Array.isArray(payload.displayClientIds)
          ? payload.displayClientIds.filter(
              (id): id is string => typeof id === "string",
            )
          : undefined;
        const refreshAccess = prepareDisplayGroupAccessRefresh(
          displayClientIds ?? [],
          groupId,
        );
        const updated = await displayGroups.update(groupId, {
          ...(typeof payload.name === "string" ? { name: payload.name } : {}),
          ...(displayClientIds !== undefined ? { displayClientIds } : {}),
        });
        if (!updated) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        refreshAccess();
        writeJson(res, 200, { displayGroup: updated });
        return;
      }
      if (!isSessionSubroute && req.method === "DELETE") {
        if (writeElevationRequired(res, principal)) return;
        if (!auth.isAuthActor(principal) || !auth.isAdmin(principal)) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
        const refreshAccess = prepareDisplayGroupAccessRefresh([], groupId);
        const removed = await displayGroups.remove(groupId);
        if (!removed) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        await auth.removeScope(displayGroupScope(groupId));
        refreshAccess();
        res.writeHead(204).end();
        return;
      }
    }
    if (url.pathname === "/api/displays/me" && req.method === "GET") {
      const principal = await resolveRequestPrincipal(req);
      const client = principal.device
        ? (auth.getDevice(principal.device.id) ?? principal.device)
        : undefined;
      const isDisplay = Boolean(
        client && auth.can(principal, displayScope(client.id), "output"),
      );
      const group = client
        ? displayGroups.groupOfDisplay(client.id)
        : undefined;
      const room = client
        ? displayGroups.getCastRoomForDisplay(client.id)
        : undefined;
      writeJson(res, 200, {
        display: isDisplay,
        name: client?.label ?? "",
        code: client?.code ?? "",
        ...(group
          ? { displayGroupId: group.id, displayGroupName: group.name }
          : {}),
        mode: client ? (displays.modes[client.id] ?? "projector") : "projector",
        ...(isDisplay && room ? { room } : {}),
      });
      return;
    }
    if (url.pathname === "/api/displays/me" && req.method === "PATCH") {
      const principal = await resolveRequestPrincipal(req);
      const client = principal.device;
      if (!client) {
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
      if (!auth.can(principal, displayScope(client.id), "output")) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
      await mutateDisplays((current) => ({
        ...current,
        modes: { ...current.modes, [client.id]: mode },
      }));
      writeJson(res, 200, { mode });
      return;
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      const principal = await resolveRequestPrincipal(req);
      if (principal.patId !== undefined) {
        writeJson(res, 403, { error: "pat_forbidden" });
        return;
      }
      const isAdmin = auth.isAdmin(principal);
      const rooms = live.listRooms(
        (roomId) =>
          isAdmin || auth.can(principal, sessionScope(roomId), "follower"),
      );
      writeJson(
        res,
        200,
        rooms.map((room) => {
          const scope = sessionScope(room.id);
          const roles = sessionRoles.filter((role) =>
            auth.can(principal, scope, role),
          );
          const plan = Array.isArray(room.plan)
            ? (room.plan as SessionPlanEntry[])
            : [];
          const currentSong = plan.find(
            (entry) => entry.id === room.currentEntry,
          );
          return {
            id: room.id,
            ...(room.title ? { title: room.title } : {}),
            created: room.created,
            lastActivity: room.lastActivity,
            participants: room.participants,
            ...(room.currentEntry ? { currentEntry: room.currentEntry } : {}),
            ...(currentSong?.title ? { currentSong: currentSong.title } : {}),
            roles,
            rights: roles,
          };
        }),
      );
      return;
    }
    if (url.pathname === "/api/libraries" && req.method === "GET") {
      const principal = await resolveRequestPrincipal(req);
      const result = await Promise.all(
        [...libraries]
          .filter(([name]) => libraryRightsFor(principal, name).viewer)
          .map(async ([name, library]) => {
            const metadata = libraryMetadata.get(name)!;
            return {
              name,
              head: await library.head(),
              source: metadata.source,
              public: anonymousLibraryViewer(name),
              rights: libraryRightsFor(principal, name),
            };
          }),
      );
      writeJson(res, 200, result);
      return;
    }
    if (url.pathname === "/api/libraries" && req.method === "POST") {
      const principal = await resolveRequestPrincipal(req);
      if (writeElevationRequired(res, principal)) return;
      if (principal.patId) {
        writeJson(res, 403, { error: "pat_forbidden" });
        return;
      }
      if (!auth.can(principal, "server", "createLibraries")) {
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
        ("public" in payload && typeof payload.public !== "boolean")
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const name = payload.name;
      const isPublic = payload.public === true;
      if (
        isPublic &&
        !auth.isAdmin(principal) &&
        !serverSettings.allowPublicLibraries
      ) {
        writeJson(res, 403, { error: "forbidden" });
        return;
      }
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
            parseLfsPointer,
          });
          const createdHead = await library.head();
          stop = await library.watch((commit) => {
            void scheduleLibraryRefresh(name, commit).catch(() => undefined);
          });
          const record: ManagedLibrary = {
            name,
            createdAt: new Date().toISOString(),
          };
          await markLibraryFolder(libraryPath, record.createdAt);
          const next = [...managedLibraries, record];
          const saved = await saveManagedLibraries(
            adminStore,
            savedManagedLibraries,
            next,
          );
          // A sync that isn't loaded yet can hold another library of that name.
          const kept = await adminStore.read(`libraries/${name}.json`);
          if (
            (JSON.parse(kept ?? "{}") as Partial<ManagedLibrary>).createdAt !==
            record.createdAt
          ) {
            stop();
            await rm(libraryPath, { recursive: true, force: true });
            writeJson(res, 409, { error: "exists" });
            return;
          }
          savedManagedLibraries = saved;
          managedLibraries = next;
          libraries.set(record.name, library);
          libraryMetadata.set(record.name, {
            source: "managed",
            createdAt: record.createdAt,
          });
          if (principal.user) {
            await auth.grantSystem(
              userSubject(principal.user.id),
              libraryScope(record.name),
              ["owner"],
            );
          }
          if (isPublic) {
            await auth.grantSystem("anonymous", libraryScope(record.name), [
              "viewer",
            ]);
          }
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
      const principal = await resolveRequestPrincipal(req);
      if (writeElevationRequired(res, principal)) return;
      if (principal.patId) {
        writeJson(res, 403, { error: "pat_forbidden" });
        return;
      }
      const isLibraryOwner = () =>
        auth.can(principal, libraryScope(name), "owner");
      if (!isLibraryOwner()) {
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
        if (
          requestedPublic &&
          !auth.isAdmin(principal) &&
          !serverSettings.allowPublicLibraries
        ) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
      }
      await withLibraryMutationLock(async () => {
        // A sync may have replaced the library while waiting for the lock.
        if (!isLibraryOwner()) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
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
          await auth.setSubjectGrant(
            principal,
            "anonymous",
            libraryScope(name),
            requestedPublic ? ["viewer"] : [],
          );
          writeJson(res, 200, {
            name,
            public: anonymousLibraryViewer(name),
          });
          return;
        }
        const library = libraries.get(name);
        if (!library) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        const previous = managedLibraries;
        const next = previous.filter((item) => item.name !== name);
        libraries.delete(name);
        libraryMetadata.delete(name);
        lfsStores.delete(name);
        let persisted = false;
        try {
          savedManagedLibraries = await saveManagedLibraries(
            adminStore,
            savedManagedLibraries,
            next,
          );
          managedLibraries = next;
          persisted = true;
          await auth.removeScope(`library:${name}`);
        } catch (error) {
          libraries.set(name, library);
          libraryMetadata.set(name, metadata);
          if (persisted) {
            managedLibraries = previous;
            savedManagedLibraries = await saveManagedLibraries(
              adminStore,
              savedManagedLibraries,
              previous,
            ).catch((rollbackError: unknown) => {
              console.error(
                "Could not restore managed libraries",
                rollbackError,
              );
              return savedManagedLibraries;
            });
          }
          throw error;
        }
        stopWatchingLibrary(name);
        await archiveLibraryFolder(realDataDir, name).catch(
          (error: unknown) => {
            console.error(
              `Could not archive removed library "${name}"; retrying at the next start`,
              error,
            );
          },
        );
        res.writeHead(204).end();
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
      if (parts[3] === "lfs") {
        if (parts.length === 4 && req.method === "POST") {
          const principal = await resolveRequestPrincipal(req);
          if (!libraryRightsFor(principal, name).editor) {
            writeJson(res, 403, { error: "forbidden" });
            return;
          }
          const expectedOidHeader = req.headers["x-expected-oid"];
          const expectedSizeHeader = req.headers["x-expected-size"];
          const expectedOid =
            typeof expectedOidHeader === "string" && expectedOidHeader.trim()
              ? expectedOidHeader.trim().toLowerCase()
              : undefined;
          const expectedSize =
            typeof expectedSizeHeader === "string" &&
            /^\d+$/.test(expectedSizeHeader.trim())
              ? Number(expectedSizeHeader.trim())
              : undefined;
          try {
            const store = await lfsStoreFor(name);
            const stored = await store.writeStream(req, {
              ...(expectedOid ? { expectedOid } : {}),
              ...(expectedSize !== undefined ? { expectedSize } : {}),
            });
            writeJson(res, 200, stored);
          } catch (error) {
            if (error instanceof LfsObjectTooLargeError) {
              writeJson(res, 413, {
                error: "too_large",
                maxBytes: error.maxBytes,
              });
            } else if (error instanceof LfsIntegrityError) {
              writeJson(res, 422, {
                error: "integrity",
                message: error.message,
              });
            } else {
              throw error;
            }
          }
          return;
        }
        if (parts.length === 5 && req.method === "HEAD") {
          const principal = await resolveRequestPrincipal(req);
          if (!libraryRightsFor(principal, name).editor) {
            res.writeHead(404).end();
            return;
          }
          const oid = parts[4]!.toLowerCase();
          if (!isLfsOid(oid)) {
            res.writeHead(400).end();
            return;
          }
          const info = await (await lfsStoreFor(name)).stat(oid);
          if (!info) {
            res.writeHead(404).end();
            return;
          }
          res.writeHead(200, { "Content-Length": String(info.size) }).end();
          return;
        }
      }
      if (
        parts[3] === "commit" &&
        parts.length === 4 &&
        req.method === "POST"
      ) {
        const principal = await resolveRequestPrincipal(req);
        if (!libraryRightsFor(principal, name).editor) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
        let rawBody: unknown;
        try {
          const bytes = await bodyBytes(req, 1024 * 1024);
          rawBody = JSON.parse(bytes.toString("utf8"));
        } catch {
          writeJson(res, 400, { error: "invalid_json" });
          return;
        }
        const body = rawBody as {
          message?: unknown;
          baseCommit?: unknown;
          files?: unknown;
          ensureLfsAttributes?: unknown;
        };
        if (
          !body ||
          typeof body !== "object" ||
          !Array.isArray(body.files) ||
          body.files.length === 0
        ) {
          writeJson(res, 400, { error: "invalid_files" });
          return;
        }
        if (
          body.baseCommit !== undefined &&
          (typeof body.baseCommit !== "string" ||
            !isGitObjectId(body.baseCommit))
        ) {
          writeJson(res, 400, { error: "invalid_base_commit" });
          return;
        }
        const message =
          typeof body.message === "string" && body.message.trim()
            ? body.message.trim().slice(0, 200)
            : "Update arrangement";
        const store = await lfsStoreFor(name);
        const changes: Array<{
          path: string;
          content: Uint8Array | string | null;
        }> = [];
        for (const entry of body.files) {
          if (
            !entry ||
            typeof entry !== "object" ||
            typeof (entry as { path?: unknown }).path !== "string"
          ) {
            writeJson(res, 400, { error: "invalid_files" });
            return;
          }
          const item = entry as {
            path: string;
            content?: unknown;
            encoding?: unknown;
            lfs?: unknown;
          };
          if (!validRepositoryPath(item.path)) {
            writeJson(res, 400, { error: "invalid_path" });
            return;
          }
          if (item.lfs !== undefined) {
            const lfs = item.lfs as { oid?: unknown; size?: unknown };
            if (
              !lfs ||
              typeof lfs !== "object" ||
              typeof lfs.oid !== "string" ||
              !isLfsOid(lfs.oid) ||
              typeof lfs.size !== "number" ||
              !Number.isSafeInteger(lfs.size) ||
              lfs.size < 0
            ) {
              writeJson(res, 400, { error: "invalid_lfs_pointer" });
              return;
            }
            const stored = await store.stat(lfs.oid);
            if (!stored || stored.size !== lfs.size) {
              writeJson(res, 422, {
                error: "missing_lfs_object",
                oid: lfs.oid,
              });
              return;
            }
            changes.push({
              path: item.path,
              content: formatLfsPointer(stored),
            });
          } else if (item.content === null) {
            changes.push({ path: item.path, content: null });
          } else if (typeof item.content === "string") {
            if (item.encoding === undefined) {
              changes.push({ path: item.path, content: item.content });
              continue;
            }
            if (
              item.encoding !== "base64" ||
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
                item.content,
              )
            ) {
              writeJson(res, 400, { error: "invalid_files" });
              return;
            }
            changes.push({
              path: item.path,
              content: Buffer.from(item.content, "base64"),
            });
          } else {
            writeJson(res, 400, { error: "invalid_files" });
            return;
          }
        }
        if (
          Array.isArray(body.ensureLfsAttributes) &&
          body.ensureLfsAttributes.length > 0 &&
          !changes.some((c) => c.path === ".gitattributes")
        ) {
          const patterns = body.ensureLfsAttributes.filter(
            (p): p is string => typeof p === "string" && p.trim().length > 0,
          );
          if (patterns.length > 0) {
            let existingAttr: string | undefined;
            try {
              existingAttr = new TextDecoder().decode(
                await library.readFile(".gitattributes"),
              );
            } catch {
              existingAttr = undefined;
            }
            const nextAttr = ensureGitattributesLfs(existingAttr, patterns);
            if (nextAttr.changed) {
              changes.push({
                path: ".gitattributes",
                content: nextAttr.content,
              });
            }
          }
        }
        try {
          const currentPrincipal = await resolveRequestPrincipal(req);
          if (!libraryRightsFor(currentPrincipal, name).editor) {
            writeJson(res, 403, { error: "forbidden" });
            return;
          }
          const commit = await library.commitChanges(
            changes,
            {
              message,
              author: apiCommitAuthor(currentPrincipal),
            },
            {
              ...(typeof body.baseCommit === "string"
                ? { baseCommit: body.baseCommit }
                : {}),
              beforeCommit: async () => {
                const commitPrincipal = await resolveRequestPrincipal(req);
                if (!libraryRightsFor(commitPrincipal, name).editor)
                  throw Object.assign(new Error("forbidden"), {
                    statusCode: 403,
                  });
              },
            },
          );
          void scheduleLibraryRefresh(name, commit).catch((cause: unknown) => {
            console.error(
              `Could not refresh live sessions after committing "${name}"`,
              cause,
            );
          });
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
          const principal = await resolveRequestPrincipal(req);
          if (!libraryRightsFor(principal, name).editor) {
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
            const currentPrincipal = await resolveRequestPrincipal(req);
            if (!libraryRightsFor(currentPrincipal, name).editor) {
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
                  const commitPrincipal = await resolveRequestPrincipal(req);
                  if (!libraryRightsFor(commitPrincipal, name).editor)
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
            announceLibraryChange(name, commit);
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

  // Songs may not be synced yet, so only the shape can be checked. A new room has no state.
  const applyPeerSnapshot = async (snapshot: LiveRoomSnapshot) =>
    isSessionPlan(snapshot?.plan) &&
    (snapshot.state === null || isSessionState(snapshot.state)) &&
    live.applyRemoteSnapshot(snapshot);

  if (isPrimaryPeer) {
    peerLiveHub = createPeerLiveHub({
      peerId: peerConfig.id ?? "primary",
      authenticatePeer,
      listSnapshots: () => live.listRoomSnapshots(),
      applySnapshot: applyPeerSnapshot,
      listEnded: () => live.listEndedRooms(),
      applyEnd: (roomId, endedAt) => live.applyRemoteEnd(roomId, endedAt),
    });
    adminStore.onCommit(() => peerLiveHub?.broadcastSyncHint("admin"));
  }

  server.on("upgrade", (req, socket, head) => {
    const stream = socket as Duplex;
    if (peerLiveHub?.handleUpgrade(req, stream, head)) return;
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
  void readApi.warmPublications().catch(() => undefined);
  const liveAccessRefreshTimer = setInterval(
    () => {
      void liveServerRef.current?.refreshAccess();
    },
    testLiveAccessRefreshInterval(config) ?? 30_000,
  );
  liveAccessRefreshTimer.unref();
  if (isLocalPeer && peerConfig.primaryUrl && peerConfig.token) {
    peerSync = createPeerSyncService({
      peerId: peerConfig.id ?? "local",
      primaryUrl: peerConfig.primaryUrl,
      allowHttp: config.peer?.allowHttp,
      token: peerConfig.token,
      syncIntervalSec: peerConfig.syncIntervalSec ?? 60,
      adminDir: adminStore.dir,
      getLibrary: ({ name, createdAt }) => {
        const local = libraryMetadata.get(name)?.createdAt;
        // `--lib` libraries have no creation date: their name identifies them.
        if (
          local !== undefined &&
          createdAt !== undefined &&
          local !== createdAt
        ) {
          return undefined;
        }
        const library = peerSyncedLibrary(name);
        if (!library) return undefined;
        return {
          dir: library.dir,
          head: () => library.head(),
          lfsStore: () => lfsStoreFor(name),
        };
      },
      applyAdminChanges,
      onLibraryUpdated: async (name, result) => {
        announcedCommits.set(name, result.head);
        await scheduleLibraryRefresh(name, result.head);
      },
    });
    adminStore.onCommit(() => peerSync?.scheduleSync());
    void peerSync.syncNow();
    peerLiveClient = createPeerLiveClient({
      peerId: peerConfig.id ?? "local",
      primaryUrl: peerConfig.primaryUrl,
      allowHttp: config.peer?.allowHttp,
      token: peerConfig.token,
      listSnapshots: () => live.listRoomSnapshots(),
      applySnapshot: applyPeerSnapshot,
      listEnded: () => live.listEndedRooms(),
      applyEnd: (roomId, endedAt) => live.applyRemoteEnd(roomId, endedAt),
      onSyncHint: () => {
        peerSync?.scheduleSync();
      },
    });
  }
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
  function publicBaseUrl(): string {
    return (
      config.publicUrl?.replace(/(?<!\/)\/+$/u, "") ??
      advertisedUrls(host, serverPort)[0] ??
      `http://localhost:${serverPort}`
    );
  }
  return {
    server,
    port,
    host,
    libraries,
    async createAccessLink(rights = ["admin"]) {
      const uniqueRights = [...new Set(rights)];
      if (
        !uniqueRights.length ||
        uniqueRights.some((right) => !serverRolesSet.has(right))
      )
        throw new Error("Access link rights must be server roles");
      const bootstrap = await auth.ensureBootstrapInvite();
      if (bootstrap && uniqueRights.includes("admin")) {
        return `${publicBaseUrl()}/auth/join?i=${encodeURIComponent(bootstrap.secret)}`;
      }
      const created = await auth.createSystemInvite({
        label: "Server invite",
        grants: [
          { scope: "server", roles: uniqueRights },
          { scope: "auth", roles: ["localPassword"] },
        ],
        maxUses: 1,
        expiresInMinutes: 15,
      });
      return `${publicBaseUrl()}/auth/join?i=${encodeURIComponent(created.secret)}`;
    },
    async getBootstrapUrl() {
      if (isLocalPeer) return undefined;
      const invite = await auth.ensureBootstrapInvite();
      if (!invite) return undefined;
      return `${publicBaseUrl()}/auth/join?i=${encodeURIComponent(invite.secret)}`;
    },
    ...(peerSync ? { syncPeerNow: () => peerSync!.syncNow() } : {}),
    async close() {
      clearInterval(liveAccessRefreshTimer);
      peerLiveClient?.close();
      await peerSync?.stop();
      await peerLiveHub?.close().catch(() => undefined);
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
      pairRights = ["admin"];
    } else if (arg.startsWith("--pair=")) {
      pairRights = arg
        .slice("--pair=".length)
        .split(",")
        .map((right) => right.trim());
      if (
        !pairRights.length ||
        pairRights.some((right) => !right || !serverRolesSet.has(right))
      )
        throw new Error(
          "--pair roles must be admin,createLibraries,createSessions",
        );
    } else if (arg === "--public-url") {
      const value = args[++i];
      if (!value) throw new Error("--public-url requires a URL");
      config.publicUrl = value;
    } else if (arg === "--trust-proxy") {
      config.trustProxy = true;
    } else if (arg === "--config") {
      const value = args[++i];
      if (!value) throw new Error("--config requires a path");
      config.configPath = resolve(value);
    } else if (arg === "--ui") {
      const value = args[++i];
      if (!value) throw new Error("--ui requires a path");
      config.uiPath = resolve(value);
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

export {
  publishSite,
  publishUsageText,
  runPublishCli,
  type PublishedLibrary,
  type PublishOptions,
  type PublishResult,
  type PublishSource,
} from "./publish.js";

export function cliUsageText(): string {
  return [
    "Usage: musicociel [directory] [options]",
    "",
    "Options:",
    "  --lib name=path       Add a public library from the command line",
    "  --data path           Set the server data directory",
    "  --host host           Set the bind address",
    "  --port port           Set the listen port",
    "  --trust-proxy         Trust X-Forwarded-For from the configured proxy",
    "  --ui path             Override available UI features",
    "  --pair[=rights]       Create a one-use server access link",
    "  -h, --help            Show this help",
    "",
    "Subcommands:",
    "  musicociel users <list|add|passwd|groups|remove>  Manage local accounts",
    "  musicociel publish [source...] --out <dir>        Build a static site",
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
  const { execFile } = await import("node:child_process");
  const probeResults = await Promise.all(
    parsed.noticePaths.map(
      (path) =>
        new Promise<boolean>((resolveProbe) => {
          execFile(
            "git",
            ["-C", path, "rev-parse", "--is-inside-work-tree"],
            (error) => resolveProbe(!error),
          );
        }),
    ),
  );
  probeResults.forEach((isGitWorkingCopy, index) => {
    if (!isGitWorkingCopy)
      log(
        `Notice: ${parsed.noticePaths[index]} is not a git working copy; initializing it.`,
      );
  });
  const fileConfig = await loadServerConfig(parsed.config.dataDir);
  const uiPath =
    parsed.config.uiPath ??
    (fileConfig.ui ? resolve(parsed.config.dataDir, fileConfig.ui) : undefined);
  const uiOverride = uiPath
    ? parseServerUiOverride(await readFile(uiPath, "utf8"))
    : undefined;
  const publicUrl = normalizePublicUrl(
    parsed.config.publicUrl ?? fileConfig.publicUrl,
  );
  const trustProxy =
    parsed.config.trustProxy === true ||
    process.env.MUSICOCIEL_TRUST_PROXY === "1" ||
    fileConfig.trustProxy === true;
  const smtp = parsed.config.smtp ?? fileConfig.smtp;
  const lfs = parsed.config.lfs ?? fileConfig.lfs;
  const mergedConfig: ServerConfig = {
    ...parsed.config,
    ...(publicUrl ? { publicUrl } : {}),
    trustProxy,
    ...(fileConfig.cookieSecretFile
      ? { cookieSecretFile: fileConfig.cookieSecretFile }
      : {}),
    ...(smtp ? { smtp } : {}),
    ...(lfs ? { lfs } : {}),
    ...(uiOverride ? { uiOverride } : {}),
    ...(fileConfig.auth.oidc.length > 0 ? { oidc: fileConfig.auth.oidc } : {}),
    ...(fileConfig.peer ? { peer: fileConfig.peer } : {}),
  };
  const running = await startServer(mergedConfig);
  const urls = advertisedUrls(running.host, running.port);
  for (const url of urls) log(`Musicociel: ${url}`);
  if (!urls.length)
    log("Phones cannot reach this server from the local network.");
  if (!running.libraries.size)
    log(
      "No libraries configured. Add one from the web interface or use --lib.",
    );
  const bootstrapUrl = await running.getBootstrapUrl();
  if (bootstrapUrl) {
    log(`First-run admin bootstrap (1-use, 15m): ${bootstrapUrl}`);
    log(await QRCode.toString(bootstrapUrl, { type: "terminal", small: true }));
  }
  if (parsed.pairRights) {
    const accessUrl = await running.createAccessLink(parsed.pairRights);
    log(`Access invite: ${accessUrl}`);
    log(await QRCode.toString(accessUrl, { type: "terminal", small: true }));
  }
  return running;
}
