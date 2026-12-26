declare const __MUSICOCIEL_HASH_ROUTING__: boolean | undefined;

export const HASH_ROUTING =
  typeof __MUSICOCIEL_HASH_ROUTING__ !== "undefined" &&
  __MUSICOCIEL_HASH_ROUTING__;

export function appHref(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return HASH_ROUTING ? `#${normalized}` : normalized;
}

export function appAsset(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return HASH_ROUTING ? `.${normalized}` : normalized;
}

export const deviceTokenKey = "musicociel.deviceToken";
export const deviceNameKey = "musicociel.deviceName";
export const AUTH_CHANGED_EVENT = "musicociel:auth-changed";

export function notifyAuthChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

const fetchWithoutAuth = globalThis.fetch.bind(globalThis);
let staticModePromise: Promise<boolean> | undefined;
let detectedStaticMode = HASH_ROUTING;

export function isStaticMode(
  fetcher: typeof fetch = fetchWithoutAuth,
): Promise<boolean> {
  if (HASH_ROUTING) return Promise.resolve(true);
  if (typeof window === "undefined") return Promise.resolve(false);
  if (!staticModePromise) {
    staticModePromise = (async () => {
      try {
        const response = await fetcher("/server.json", { cache: "no-store" });
        const contentType = response.headers.get("content-type") ?? "";
        if (response.ok && contentType.includes("application/json")) {
          detectedStaticMode = false;
          return false;
        }
        const pubUrl = new URL("publications.json", window.location.href);
        const pubResponse = await fetcher(pubUrl, { cache: "no-store" });
        const pubType = pubResponse.headers.get("content-type") ?? "";
        const isStatic = pubResponse.ok && pubType.includes("application/json");
        detectedStaticMode = isStatic;
        return isStatic;
      } catch {
        return false;
      }
    })();
  }
  return staticModePromise;
}

export interface AuthUserSummary {
  id: string;
  name: string;
  localUsername?: string;
  identities: Array<{ provider: string; subject: string; username?: string }>;
}

export interface AuthClientSummary {
  id: string;
  code: string;
  label: string;
  kind?: "display" | "tablet";
}

export interface AuthPassSummary {
  passId: string;
  label?: string;
  expiresAt: string;
}

export interface OidcProviderSummary {
  id: string;
  name: string;
}

export interface DisplayGroupSummary {
  id: string;
  name: string;
  displayClientIds: string[];
  castRoom?: string;
  canCast?: boolean;
}

export interface ApiConfig {
  staticMode?: boolean;
  user?: AuthUserSummary;
  client?: AuthClientSummary;
  pass?: AuthPassSummary;
  isAdmin: boolean;
  needsBootstrap: boolean;
  allowPublicLibraries: boolean;
  oidcProviders: OidcProviderSummary[];
  roles: {
    server: string[];
    libraries: Record<string, string[]>;
    displayGroups: Record<string, string[]>;
  };
  displayGroups: DisplayGroupSummary[];
  superuser: boolean;
  canManageAccess: boolean;
  rights: {
    server: string[];
    libraries: Record<string, string[]>;
    displayGroups?: Record<string, string[]>;
  };
}

export interface DeviceIdentity {
  id: string;
  name: string;
}

export function ensureDevice(): Promise<DeviceIdentity | undefined> {
  return Promise.resolve(undefined);
}

export function deviceIdentity(): DeviceIdentity | undefined {
  return undefined;
}

export async function renameDevice(name: string): Promise<DeviceIdentity> {
  const trimmed = name.trim() || "Guest";
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(deviceNameKey, trimmed);
  }
  if (typeof fetch !== "undefined") {
    try {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          user?: { id?: string; name?: string };
        };
        return {
          id: data.user?.id ?? "",
          name: data.user?.name ?? trimmed,
        };
      }
    } catch {
      // Offline or unauthenticated guest pass — keep localStorage name.
    }
  }
  return { id: "", name: trimmed };
}

export function deviceToken(): string | undefined {
  return undefined;
}

export function authHeaders(headers: HeadersInit = {}): Headers {
  return new Headers(headers);
}

export function hasLibraryRight(
  libraries: Readonly<Record<string, string[]>> | undefined,
  name: string,
  role: string,
): boolean {
  if (!libraries || !Object.hasOwn(libraries, name)) return false;
  const roles = libraries[name] ?? [];
  if (roles.includes(role)) return true;
  if (role === "edit" && roles.includes("editor")) return true;
  if (role === "view" && roles.includes("viewer")) return true;
  if (role === "admin" && roles.includes("owner")) return true;
  return false;
}

export async function loadApiConfig(
  fetcher: typeof fetch = fetch,
): Promise<ApiConfig> {
  if (await isStaticMode(fetcher)) {
    return {
      staticMode: true,
      isAdmin: false,
      needsBootstrap: false,
      allowPublicLibraries: false,
      oidcProviders: [],
      roles: { server: [], libraries: {}, displayGroups: {} },
      displayGroups: [],
      superuser: false,
      canManageAccess: false,
      rights: { server: [], libraries: {} },
    };
  }
  const response = await fetcher("/api/config", {
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error(`Could not load access rights: HTTP ${response.status}`);
  const raw = (await response.json()) as Partial<ApiConfig>;
  const serverRoles = raw.roles?.server ?? raw.rights?.server ?? [];
  const libRoles = raw.roles?.libraries ?? raw.rights?.libraries ?? {};
  const dgRoles = raw.roles?.displayGroups ?? raw.rights?.displayGroups ?? {};
  const isAdmin = Boolean(raw.isAdmin || serverRoles.includes("admin"));
  return {
    ...(raw.user ? { user: raw.user } : {}),
    ...(raw.client ? { client: raw.client } : {}),
    ...(raw.pass ? { pass: raw.pass } : {}),
    isAdmin,
    needsBootstrap: Boolean(raw.needsBootstrap),
    allowPublicLibraries: Boolean(raw.allowPublicLibraries),
    oidcProviders: raw.oidcProviders ?? [],
    roles: {
      server: serverRoles,
      libraries: libRoles,
      displayGroups: dgRoles,
    },
    displayGroups: raw.displayGroups ?? [],
    superuser: isAdmin,
    canManageAccess: Boolean(raw.canManageAccess || isAdmin),
    rights: {
      server: serverRoles,
      libraries: libRoles,
      displayGroups: dgRoles,
    },
  };
}

export async function logoutAccount(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" });
}

export async function leaveGuestPass(): Promise<void> {
  await fetch("/api/auth/passes/leave", { method: "POST" });
}

export interface LibraryHead {
  name: string;
  head: string;
  source?: "cli" | "managed";
  public?: boolean;
  rights?: {
    viewer: boolean;
    editor: boolean;
    owner: boolean;
    view?: boolean;
    edit?: boolean;
    admin?: boolean;
  };
}

export interface LibraryLoadResult {
  libraries: LibraryHead[];
  reachable: boolean;
  error?: unknown;
}

export const browserFetch: typeof fetch = (input, init) =>
  globalThis.fetch(input, init);

export async function checkServerReachability(
  fetcher: typeof fetch = fetch,
): Promise<{ reachable: boolean; error?: unknown }> {
  try {
    const url =
      (await isStaticMode(fetcher)) && typeof window !== "undefined"
        ? new URL("publications.json", window.location.href)
        : "/server.json";
    await fetcher(url, { cache: "no-store" });
    return { reachable: true };
  } catch (error) {
    return { reachable: false, error };
  }
}

function cachedLibraries(): { libraries: LibraryHead[]; error?: unknown } {
  try {
    const saved = localStorage.getItem("musicociel.libraries");
    if (!saved) return { libraries: [] };
    const value: unknown = JSON.parse(saved);
    if (!Array.isArray(value))
      throw new Error("Cached libraries are not an array");
    return { libraries: value as LibraryHead[] };
  } catch (error) {
    try {
      localStorage.removeItem("musicociel.libraries");
    } catch {
      return { libraries: [], error };
    }
    return { libraries: [], error };
  }
}

export function encodedPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function libraryFileUrl(
  library: string,
  path: string,
  route = "files",
): string {
  if (
    detectedStaticMode &&
    route === "files" &&
    typeof window !== "undefined"
  ) {
    return new URL(
      `publications/${encodeURIComponent(library)}/files/${encodedPath(path)}`,
      window.location.href,
    ).toString();
  }
  return `/api/libraries/${encodeURIComponent(library)}/${route}/${encodedPath(path)}`;
}

export function librarySnapshotUrl(
  library: string,
  commit: string,
  path: string,
): string {
  return `/api/libraries/${encodeURIComponent(library)}/at/${commit}/${encodedPath(path)}`;
}

export type NewLibraryFilePut =
  { exists: true } | { exists: false; response: Response };

export async function putNewLibraryFile(
  library: string,
  path: string,
  init: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<NewLibraryFilePut> {
  const url = libraryFileUrl(library, path);
  const existing = await fetcher(url, { method: "GET", cache: "no-store" });
  if (existing.ok) return { exists: true };
  if (existing.status !== 404)
    throw new Error(`Could not check file path: HTTP ${existing.status}`);
  return {
    exists: false,
    response: await fetcher(url, { ...init, method: "PUT" }),
  };
}

export async function readLibraryFileAtHead(
  library: string,
  path: string,
  fetcher: typeof fetch = fetch,
): Promise<{ commit: string; text: string }> {
  const headsResponse = await fetcher("/api/libraries", { cache: "no-store" });
  if (!headsResponse.ok)
    throw new Error(
      `Could not load library head: HTTP ${headsResponse.status}`,
    );
  const value: unknown = await headsResponse.json();
  if (!Array.isArray(value))
    throw new Error("Library response is not an array");
  const head = (value as LibraryHead[]).find(
    (item) => item.name === library,
  )?.head;
  if (!head) throw new Error(`Library not found: ${library}`);
  const fileResponse = await fetcher(librarySnapshotUrl(library, head, path));
  if (!fileResponse.ok)
    throw new Error(`Could not reload file: HTTP ${fileResponse.status}`);
  return { commit: head, text: await fileResponse.text() };
}

export async function commitFromWriteResponse(
  response: Response,
): Promise<string> {
  const value: unknown = await response.json();
  if (
    typeof value !== "object" ||
    value === null ||
    !("commit" in value) ||
    typeof value.commit !== "string"
  )
    throw new Error("Write response does not include a commit");
  return value.commit;
}

export async function loadLibraries(
  fetcher: typeof fetch = fetch,
): Promise<LibraryLoadResult> {
  const staticMode = await isStaticMode(fetcher);
  const librariesUrl =
    staticMode && typeof window !== "undefined"
      ? new URL("publications.json", window.location.href).toString()
      : "/api/libraries";
  let response: Response;
  try {
    response = await fetcher(librariesUrl, { cache: "no-store" });
  } catch (cause) {
    const cached = cachedLibraries();
    return {
      libraries: cached.libraries,
      reachable: false,
      error: cached.error ? new AggregateError([cause, cached.error]) : cause,
    };
  }
  if (!response.ok)
    return {
      ...cachedLibraries(),
      reachable: true,
      error: new Error(`HTTP ${response.status}`),
    };
  let value: unknown;
  try {
    value = await response.json();
    if (!Array.isArray(value))
      throw new Error("Library response is not an array");
  } catch (error) {
    return { ...cachedLibraries(), reachable: true, error };
  }
  const libraries = (value as LibraryHead[]).map((lib) => ({
    ...lib,
    ...(lib.rights
      ? {
          rights: {
            ...lib.rights,
            view: lib.rights.viewer,
            edit: lib.rights.editor,
            admin: lib.rights.owner,
          },
        }
      : {}),
  }));
  try {
    localStorage.setItem("musicociel.libraries", JSON.stringify(libraries));
  } catch (error) {
    return { libraries, reachable: true, error };
  }
  return { libraries, reachable: true };
}

export async function getLibraries(
  fetcher: typeof fetch = fetch,
): Promise<LibraryHead[]> {
  const result = await loadLibraries(fetcher);
  if (result.error && !result.libraries.length) throw result.error;
  return result.libraries;
}

export async function getCurrentLibraryHead(
  library: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const response = await fetcher("/api/libraries", { cache: "no-store" });
  if (!response.ok)
    throw new Error(`Could not load library head: HTTP ${response.status}`);
  const value: unknown = await response.json();
  if (!Array.isArray(value))
    throw new Error("Library response is not an array");
  const head = (value as LibraryHead[]).find(
    (item) => item.name === library,
  )?.head;
  if (!head) throw new Error(`Library not found: ${library}`);
  return head;
}
