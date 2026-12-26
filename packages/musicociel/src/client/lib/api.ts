export const deviceTokenKey = "musicociel.deviceToken";
export const deviceNameKey = "musicociel.deviceName";

export interface DeviceIdentity {
  id: string;
  code: string;
  name: string;
  label?: string;
  created: string;
  lastSeen: string;
}

const fetchWithoutAuth = globalThis.fetch.bind(globalThis);
let currentDevice: DeviceIdentity | undefined;
let deviceBootstrap: Promise<DeviceIdentity | undefined> | undefined;

export function updateCurrentDevice(
  device: DeviceIdentity,
  token?: string,
): void {
  currentDevice = device;
  if (typeof localStorage !== "undefined") {
    if (token) localStorage.setItem(deviceTokenKey, token);
    localStorage.setItem(deviceNameKey, device.name);
  }
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent("musicociel:device", { detail: currentDevice }),
    );
}

export async function loadExistingDevice(): Promise<
  DeviceIdentity | undefined
> {
  if (typeof localStorage === "undefined") return undefined;
  const token = localStorage.getItem(deviceTokenKey) ?? "";
  const probeHeaders: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};
  const probe = await fetchWithoutAuth("/api/auth/device", {
    headers: probeHeaders,
    cache: "no-store",
  });
  if (probe.ok) {
    const result = (await probe.json()) as { device: DeviceIdentity };
    currentDevice = result.device;
    localStorage.setItem(deviceNameKey, currentDevice.name);
    return currentDevice;
  }
  if (probe.status === 401 && token) {
    localStorage.removeItem(deviceTokenKey);
  }
  return undefined;
}

async function bootstrapDevice(): Promise<DeviceIdentity | undefined> {
  if (typeof localStorage === "undefined") return undefined;
  const existing = await loadExistingDevice();
  if (existing) return existing;
  const name = localStorage.getItem(deviceNameKey) ?? "Guest";
  const response = await fetchWithoutAuth("/api/auth/device", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!response.ok) throw new Error("Could not create device");
  const result = (await response.json()) as {
    token: string;
    device: DeviceIdentity;
  };
  updateCurrentDevice(result.device, result.token);
  return currentDevice;
}

export function ensureDevice(): Promise<DeviceIdentity | undefined> {
  if (currentDevice) return Promise.resolve(currentDevice);
  if (!deviceBootstrap) {
    deviceBootstrap = bootstrapDevice().finally(() => {
      deviceBootstrap = undefined;
    });
  }
  return deviceBootstrap;
}

export function deviceIdentity(): DeviceIdentity | undefined {
  return currentDevice;
}

export async function removeCurrentDevice(): Promise<boolean> {
  const response = await fetchWithoutAuth("/api/auth/device", {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (response.status === 409) return false;
  if (!response.ok && response.status !== 204)
    throw new Error("Could not remove device");
  currentDevice = undefined;
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(deviceTokenKey);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("musicociel:device", { detail: undefined }),
    );
  }
  return true;
}

export async function renameDevice(name: string): Promise<DeviceIdentity> {
  await ensureDevice();
  const response = await fetchWithoutAuth("/api/auth/device", {
    method: "PATCH",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ name }),
  });
  if (!response.ok) throw new Error("Could not rename device");
  const result = (await response.json()) as { device: DeviceIdentity };
  currentDevice = result.device;
  localStorage.setItem(deviceNameKey, currentDevice.name);
  window.dispatchEvent(
    new CustomEvent("musicociel:device", { detail: currentDevice }),
  );
  return currentDevice;
}

function isApiRequest(input: RequestInfo | URL): boolean {
  if (typeof window === "undefined") return false;
  const value =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : input;
  try {
    const url = new URL(value, window.location.origin);
    return (
      url.origin === window.location.origin && url.pathname.startsWith("/api/")
    );
  } catch {
    return false;
  }
}

if (typeof window !== "undefined") {
  globalThis.fetch = (async (input, init) => {
    if (!isApiRequest(input)) return fetchWithoutAuth(input, init);
    const headers = new Headers(
      input instanceof Request ? input.headers : undefined,
    );
    new Headers(init?.headers).forEach((value, name) =>
      headers.set(name, value),
    );
    return fetchWithoutAuth(input, {
      ...init,
      headers: authHeaders(headers),
    });
  }) as typeof fetch;
}

export interface LinkedIdentityInfo {
  provider: string;
  subject: string;
  username?: string;
  email?: string;
  linkedAt: string;
}

export interface UserIdentity {
  id: string;
  name: string;
  email?: string;
  localUsername?: string;
  identities?: LinkedIdentityInfo[];
  groups: string[];
  provider?: string;
}

export interface AuthCapabilities {
  hasLocalAccounts: boolean;
  allowLocalSignup: boolean;
  oidcProviders: Array<{ id: string; name: string }>;
}

export interface ApiConfig {
  device?: DeviceIdentity;
  user?: UserIdentity;
  auth?: AuthCapabilities;
  superuser: boolean;
  canManageAccess: boolean;
  rights: {
    server: string[];
    libraries: Record<string, string[]>;
  };
}

export function canSignIn(auth?: AuthCapabilities): boolean {
  if (!auth) return false;
  return (
    auth.hasLocalAccounts ||
    auth.allowLocalSignup ||
    auth.oidcProviders.length > 0
  );
}

export async function logoutUser(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" });
}

export function hasLibraryRight(
  libraries: Readonly<Record<string, string[]>> | undefined,
  name: string,
  right: string,
): boolean {
  return Boolean(
    libraries &&
    Object.hasOwn(libraries, name) &&
    libraries[name]?.includes(right),
  );
}

export async function loadApiConfig(): Promise<ApiConfig> {
  const response = await fetch("/api/config", {
    headers: authHeaders(),
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error(`Could not load access rights: HTTP ${response.status}`);
  return (await response.json()) as ApiConfig;
}

export interface LibraryHead {
  name: string;
  head: string;
  source?: "cli" | "managed";
  public?: boolean;
  rights?: { view: boolean; edit: boolean; admin: boolean };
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
    await fetcher("/server.json", { cache: "no-store" });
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

export function deviceToken(): string | undefined {
  return typeof localStorage === "undefined"
    ? undefined
    : (localStorage.getItem(deviceTokenKey) ?? undefined);
}

export function authHeaders(headers: HeadersInit = {}): Headers {
  const result = new Headers(headers);
  const token = deviceToken();
  if (token) result.set("Authorization", `Bearer ${token}`);
  return result;
}

export function encodedPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function libraryFileUrl(
  library: string,
  path: string,
  route = "files",
): string {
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
  let response: Response;
  try {
    response = await fetcher("/api/libraries");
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
  const libraries = value as LibraryHead[];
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
