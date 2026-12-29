import * as m from "./paraglide/messages.js";
import {
  parseUiConfigJson,
  STATIC_UI_CONFIG,
} from "../../protocol/ui-config.js";
import type { UiConfig } from "../../protocol/ui-config.js";
import { elevatedFetch } from "./elevation.js";

export { appLink, appLinkParams } from "../../core/app-link.js";

export function appBaseUrl(): string {
  return typeof window === "undefined"
    ? ""
    : new URL(".", window.location.href).href;
}

export const deviceNameKey = "musicociel.deviceName";
export const AUTH_CHANGED_EVENT = "musicociel:auth-changed";

export function defaultGuestName(): string {
  return m.defaultGuestName();
}

export function isDefaultGuestName(name: string): boolean {
  return name === defaultGuestName() || name === "Guest";
}

export function notifyAuthChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

let uiConfigPromise: Promise<UiConfig> | undefined;
let uiConfigFetcher: typeof fetch | undefined;
let activeUiConfig: UiConfig = STATIC_UI_CONFIG;

function uiConfigUrl(pageUrl = window.location.href): URL {
  return new URL("ui.json", pageUrl);
}

function cachedUiConfig(): UiConfig | undefined {
  try {
    const saved = localStorage.getItem("musicociel.uiConfig");
    if (!saved) return undefined;
    return parseUiConfigJson(saved);
  } catch {
    return undefined;
  }
}

export function loadUiConfig(fetcher: typeof fetch = fetch): Promise<UiConfig> {
  if (typeof window === "undefined") return Promise.resolve(STATIC_UI_CONFIG);
  if (uiConfigPromise && uiConfigFetcher === fetcher) return uiConfigPromise;
  uiConfigFetcher = fetcher;
  uiConfigPromise = (async () => {
    let response: Response;
    try {
      response = await fetcher(uiConfigUrl(), { cache: "no-store" });
    } catch {
      activeUiConfig = cachedUiConfig() ?? STATIC_UI_CONFIG;
      return activeUiConfig;
    }
    const contentType = (response.headers.get("content-type") ?? "")
      .split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (!response.ok || contentType === "text/html") {
      activeUiConfig = STATIC_UI_CONFIG;
      return activeUiConfig;
    }
    try {
      activeUiConfig = parseUiConfigJson(await response.text());
      try {
        localStorage.setItem(
          "musicociel.uiConfig",
          JSON.stringify(activeUiConfig),
        );
      } catch {
        // Storage may be unavailable in a restricted browser context.
      }
      return activeUiConfig;
    } catch (error) {
      console.warn("Ignoring invalid ui.json", error);
      activeUiConfig = STATIC_UI_CONFIG;
      return activeUiConfig;
    }
  })();
  return uiConfigPromise;
}

export interface AuthUserSummary {
  id: string;
  name: string;
  email?: string;
  emailVerified?: boolean;
  localUsername?: string;
  identities: Array<{ provider: string; subject: string; username?: string }>;
}

export interface AuthDeviceSummary {
  id: string;
  code: string;
  label: string;
}

export interface AuthPassSummary {
  passId: string;
  label?: string;
  expiresAt: string;
}

export interface OidcProviderSummary {
  id: string;
  name: string;
  signInAllowed?: boolean;
}

export interface DisplayGroupSummary {
  id: string;
  name: string;
  displayClientIds: string[];
  castRoom?: string;
  canCast?: boolean;
}

export interface ApiConfig {
  features: UiConfig["features"];
  user?: AuthUserSummary;
  device?: AuthDeviceSummary;
  pass?: AuthPassSummary;
  isAdmin: boolean;
  needsBootstrap: boolean;
  allowPublicLibraries: boolean;
  allowGitAccess: boolean;
  mail: boolean;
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

export async function renameDevice(
  name: string,
  prefer: "device" | "user" = "device",
): Promise<DeviceIdentity> {
  const trimmed = name.trim() || defaultGuestName();
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(deviceNameKey, trimmed);
  }
  if (typeof fetch !== "undefined") {
    const renamePairedDevice = async () => {
      const deviceResponse = await fetch("/api/auth/device", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: trimmed }),
      });
      if (!deviceResponse.ok) return undefined;
      const data = (await deviceResponse.json()) as {
        device?: { id?: string; label?: string };
      };
      return {
        id: data.device?.id ?? "",
        name: data.device?.label ?? trimmed,
      };
    };
    const renameUser = async () => {
      const res = await elevatedFetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) return undefined;
      const data = (await res.json()) as {
        user?: { id?: string; name?: string };
      };
      return {
        id: data.user?.id ?? "",
        name: data.user?.name ?? trimmed,
      };
    };
    try {
      const attempts =
        prefer === "user"
          ? [renameUser, renamePairedDevice]
          : [renamePairedDevice, renameUser];
      for (const attempt of attempts) {
        const result = await attempt();
        if (result) return result;
      }
    } catch {
      // Offline or unauthenticated guest pass — keep localStorage name.
    }
  }
  return { id: "", name: trimmed };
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
  const uiConfig = await loadUiConfig(fetcher);
  if (!uiConfig.features.account) {
    return {
      features: uiConfig.features,
      isAdmin: false,
      needsBootstrap: false,
      allowPublicLibraries: false,
      allowGitAccess: false,
      mail: false,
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
  const raw = (await response.json()) as Partial<ApiConfig> & {
    passes?: Array<{ linkId: string; label?: string; expires: string }>;
  };
  const serverRoles = raw.roles?.server ?? raw.rights?.server ?? [];
  const libRoles = raw.roles?.libraries ?? raw.rights?.libraries ?? {};
  const dgRoles = raw.roles?.displayGroups ?? raw.rights?.displayGroups ?? {};
  const isAdmin = Boolean(raw.isAdmin || serverRoles.includes("admin"));
  const pass =
    raw.pass ??
    (raw.passes?.[0]
      ? {
          passId: raw.passes[0].linkId,
          label: raw.passes[0].label,
          expiresAt: raw.passes[0].expires,
        }
      : undefined);
  return {
    features: uiConfig.features,
    ...(raw.user ? { user: raw.user } : {}),
    ...(raw.device ? { device: raw.device } : {}),
    ...(pass ? { pass } : {}),
    isAdmin,
    needsBootstrap: Boolean(raw.needsBootstrap),
    allowPublicLibraries: Boolean(raw.allowPublicLibraries),
    allowGitAccess: Boolean(raw.allowGitAccess),
    mail: Boolean(raw.mail),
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

export function principalKey(config: ApiConfig | undefined): string {
  if (!config) return "anonymous";
  if (config.user) return `user:${config.user.id}`;
  if (config.device) return `device:${config.device.id}`;
  if (config.pass) return `pass:${config.pass.passId}`;
  return "anonymous";
}

function clearStoredSetlistDrafts(): void {
  if (typeof localStorage === "undefined") return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (
        key &&
        (key.startsWith("musicociel.setlistDraft.") ||
          key === "musicociel.currentList")
      ) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage may be unavailable in a restricted browser context.
  }
}

export async function logoutAccount(): Promise<void> {
  clearStoredSetlistDrafts();
  await fetch("/api/auth/logout", { method: "POST" });
}

export async function leaveGuestPass(): Promise<void> {
  clearStoredSetlistDrafts();
  await fetch("/api/auth/pass", { method: "DELETE" });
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
    const url = typeof window === "undefined" ? "/ui.json" : uiConfigUrl();
    await fetcher(url, { cache: "no-store" });
    return { reachable: true };
  } catch (error) {
    return { reachable: false, error };
  }
}

export function cachedLibraries(): {
  libraries: LibraryHead[];
  error?: unknown;
} {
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

export function libraryBaseUrl(library: string, pageUrl?: string): string {
  const currentPageUrl =
    pageUrl ??
    (typeof window === "undefined" ? undefined : window.location.href);
  if (currentPageUrl === undefined)
    return `/api/libraries/${encodeURIComponent(library)}/`;
  return new URL(
    `${encodeURIComponent(library)}/`,
    new URL(activeUiConfig.libraries.base, uiConfigUrl(currentPageUrl)),
  ).toString();
}

export function libraryFileUrl(
  library: string,
  path: string,
  route = "files",
): string {
  return `${libraryBaseUrl(library)}${route.replace(/^\/+/u, "")}/${encodedPath(path)}`;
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
  const uiConfig = await loadUiConfig(fetcher);
  const librariesUrl =
    typeof window === "undefined"
      ? "/api/libraries"
      : new URL(
          uiConfig.libraries.index,
          uiConfigUrl(window.location.href),
        ).toString();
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
