import {
  MemoryTokenStore,
  type AccessLock,
  type AccessLockInput,
  type DeviceInfo,
  type GrantLevel,
  type GroupInfo,
  type ManagedPassInfo,
  type PassInfo,
  type PassGrant,
  type PatScope,
  type TokenStore,
  type AccountUserInfo,
} from "./index.js";

export type {
  AccountUserInfo,
  DeviceInfo,
  GroupInfo,
  ManagedPassInfo,
  TokenStore,
} from "./index.js";
export { MemoryTokenStore } from "./index.js";

export interface AuthRequestReplay {
  method: string;
  path: string;
  body?: unknown | undefined;
  query?: Record<string, string | number | undefined> | undefined;
}

export interface AuthClientOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  tokenStore?: TokenStore;
  onElevationRequired?: (
    details: AuthRequestReplay,
  ) => Promise<boolean> | boolean;
}

export interface AuthApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
}

export interface Page<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
}

export interface InviteInfo {
  id: string;
  kind: "bootstrap" | "user";
  label: string;
  secret?: string;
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

export interface PatInfo {
  id: string;
  label: string;
  prefix: string;
  created: string;
  lastUsed?: string;
  expiresAt?: string;
  revoked?: boolean;
  scopes?: PatScope[];
}

export interface DirectoryEntryInfo {
  subject: string;
  kind: string;
  name: string;
  details?: {
    memberCount?: number;
    code?: string;
    localUsername?: string;
    providers?: string[];
    stableId?: string;
  };
}

export interface PairingInfo {
  id: string;
  label: string;
  reconnectDeviceId?: string;
  redeemedDeviceId?: string;
  expires: string;
  status: "pending" | "expired" | "redeemed";
  created: string;
}

export interface ListedDeviceInfo {
  device: DeviceInfo;
  grants: Array<{ scope: string; roles: string[]; level: GrantLevel }>;
  groups: string[];
  pairings: PairingInfo[];
}

export interface ListedGroupInfo extends GroupInfo {
  grants: Array<{ scope: string; roles: string[]; level: GrantLevel }>;
}

export interface AdminUserInfo extends AccountUserInfo {
  local: boolean;
  hasPassword: boolean;
  canUseLocalPassword: boolean;
  grants: Array<{ scope: string; roles: string[]; level: GrantLevel }>;
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

async function errorFrom(response: Response): Promise<AuthApiError> {
  const body = (await response.json().catch(() => undefined)) as
    Record<string, unknown> | undefined;
  const code = typeof body?.error === "string" ? body.error : "request_failed";
  const error = new Error(code) as AuthApiError;
  error.status = response.status;
  error.code = code;
  const details = Object.fromEntries(
    Object.entries(body ?? {}).filter(([key]) => key !== "error"),
  );
  if (Object.keys(details).length > 0) error.details = details;
  return error;
}

export function createAuthClient(options: AuthClientOptions = {}) {
  const apiBase = (options.apiBase ?? "/api/auth").replace(/\/+$/u, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const tokenStore = options.tokenStore ?? new MemoryTokenStore();

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string | number | undefined>,
    retried = false,
  ): Promise<T> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== "") params.set(key, String(value));
    }
    const suffix = params.size ? `?${params.toString()}` : "";
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const token = await tokenStore.get();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(`${apiBase}${path}${suffix}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const error = await errorFrom(response);
      if (
        error.code === "elevation_required" &&
        !retried &&
        options.onElevationRequired &&
        (await options.onElevationRequired({ method, path, body, query }))
      ) {
        return request<T>(method, path, body, query, true);
      }
      throw error;
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  return {
    login(username: string, password: string) {
      return request<{ user: AccountUserInfo }>("POST", "/login", {
        username,
        password,
      });
    },
    signup(input: {
      username: string;
      name: string;
      password: string;
      inviteSecret?: string;
    }) {
      return request<{ user: AccountUserInfo }>("POST", "/signup", input);
    },
    logout() {
      return request<{ ok: true }>("POST", "/logout", {});
    },
    elevate(password: string) {
      return request<{ elevatedUntil: string }>("POST", "/me/elevate", {
        password,
      });
    },
    replay(details: AuthRequestReplay) {
      return request<unknown>(
        details.method,
        details.path,
        details.body,
        details.query,
      );
    },
    forgotPassword(identifier: string) {
      return request<{ ok: true }>("POST", "/password/forgot", { identifier });
    },
    resetPassword(token: string, password: string) {
      return request<{ ok: true }>("POST", "/password/reset", {
        token,
        password,
      });
    },
    verifyEmail(token: string) {
      return request<{ ok: true }>("POST", "/email/verify", { token });
    },
    updateProfile(input: { name?: string }) {
      return request<{ user: AccountUserInfo }>("PATCH", "/me", input);
    },
    setLocalCredentials(input: { username?: string; password?: string }) {
      return request<{ user: AccountUserInfo }>("POST", "/me/local", input);
    },
    updateEmail(email: string) {
      return request<{ user: AccountUserInfo; verificationSent: boolean }>(
        "POST",
        "/me/email",
        { email },
      );
    },
    unlinkIdentity(provider: string, subject: string) {
      return request<{ ok: true }>(
        "DELETE",
        `/me/identities/${encode(provider)}/${encode(subject)}`,
      );
    },
    listTokens() {
      return request<PatInfo[]>("GET", "/tokens");
    },
    createToken(input: {
      label: string;
      expiresInDays?: number;
      scopes?: PatScope[];
    }) {
      return request<{ token: string; pat: PatInfo }>("POST", "/tokens", input);
    },
    deleteToken(id: string) {
      return request<void>("DELETE", `/tokens/${encode(id)}`);
    },
    listUsers(query?: { q?: string; offset?: number; limit?: number }) {
      return request<Page<AdminUserInfo>>("GET", "/users", undefined, query);
    },
    createUser(input: {
      username: string;
      name: string;
      password?: string;
      email?: string;
    }) {
      return request<AdminUserInfo>("POST", "/users", input);
    },
    getUser(id: string) {
      return request<AdminUserInfo>("GET", `/users/${encode(id)}`);
    },
    updateUser(
      id: string,
      input: {
        name?: string;
        email?: string | null;
        disabled?: boolean;
        password?: string;
        localUsername?: string;
      },
    ) {
      return request<AdminUserInfo & { emailVerificationSent?: boolean }>(
        "PATCH",
        `/users/${encode(id)}`,
        input,
      );
    },
    deleteUser(id: string) {
      return request<void>("DELETE", `/users/${encode(id)}`);
    },
    deleteUserPassword(id: string) {
      return request<AdminUserInfo>("DELETE", `/users/${encode(id)}/password`);
    },
    createUserPasswordResetLink(id: string) {
      return request<{ url: string; expiresAt: string }>(
        "POST",
        `/users/${encode(id)}/reset-link`,
        {},
      );
    },
    sendUserPasswordResetEmail(id: string) {
      return request<{ ok: true }>(
        "POST",
        `/users/${encode(id)}/reset-email`,
        {},
      );
    },
    directory(query: {
      q?: string;
      kind?: string;
      scope?: string;
      offset?: number;
      limit?: number;
      subjects?: string;
    }) {
      return request<Page<DirectoryEntryInfo>>(
        "GET",
        "/directory",
        undefined,
        query,
      );
    },
    listInvites(query?: { q?: string; offset?: number; limit?: number }) {
      return request<Page<InviteInfo>>("GET", "/invites", undefined, query);
    },
    getInvite(id: string) {
      return request<{ invite: InviteInfo }>("GET", `/invites/${encode(id)}`);
    },
    updateInvite(
      id: string,
      input: {
        label?: string;
        level?: GrantLevel;
        disabled?: boolean;
        expires?: string | null;
        maxUses?: number | null;
        grants?: PassGrant[];
        groups?: string[];
      },
    ) {
      return request<{ invite: InviteInfo }>(
        "PATCH",
        `/invites/${encode(id)}`,
        input,
      );
    },
    createInvite(input: {
      label: string;
      level?: GrantLevel;
      expiresInMinutes?: number;
      maxUses?: number;
      grants?: Array<{ scope: string; roles: string[]; level?: GrantLevel }>;
      groups?: string[];
    }) {
      return request<{ invite: InviteInfo; secret: string }>(
        "POST",
        "/invites",
        input,
      );
    },
    previewInvite(secret: string) {
      return request<{ invite: InviteInfo }>("POST", "/invites/preview", {
        secret,
      });
    },
    redeemInvite(secret: string) {
      return request<{
        ok: true;
        grants: PassGrant[];
        groups: string[];
      }>("POST", "/invites/redeem", { secret });
    },
    deleteInvite(id: string) {
      return request<void>("DELETE", `/invites/${encode(id)}`);
    },
    listPasses(query?: {
      q?: string;
      scope?: string;
      offset?: number;
      limit?: number;
    }) {
      return request<Page<ManagedPassInfo>>("GET", "/passes", undefined, query);
    },
    createPass(input: {
      label: string;
      level?: GrantLevel;
      expiresInMinutes?: number;
      grants: Array<{ scope: string; roles: string[] }>;
    }) {
      return request<{ pass: ManagedPassInfo }>("POST", "/passes", input);
    },
    getPass(id: string) {
      return request<{ pass: ManagedPassInfo }>("GET", `/passes/${encode(id)}`);
    },
    updatePass(
      id: string,
      input: {
        label?: string;
        level?: GrantLevel;
        disabled?: boolean;
        expires?: string;
        grants?: PassGrant[];
      },
    ) {
      return request<{ pass: ManagedPassInfo }>(
        "PATCH",
        `/passes/${encode(id)}`,
        input,
      );
    },
    deletePass(id: string) {
      return request<void>("DELETE", `/passes/${encode(id)}`);
    },
    redeemPass(secret: string) {
      return request<{ pass: PassInfo }>("POST", "/passes/redeem", { secret });
    },
    forgetPass() {
      return request<void>("DELETE", "/pass");
    },
    listDevices(query?: { q?: string; offset?: number; limit?: number }) {
      return request<Page<ListedDeviceInfo>>(
        "GET",
        "/devices",
        undefined,
        query,
      );
    },
    createDevice(input: { label: string }) {
      return request<{ device: DeviceInfo }>("POST", "/devices", input);
    },
    getDevice(id: string) {
      return request<ListedDeviceInfo>("GET", `/devices/${encode(id)}`);
    },
    disconnectDevice(id: string) {
      return request<void>("POST", `/devices/${encode(id)}/disconnect`, {});
    },
    createPairing(input: {
      label: string;
      level?: GrantLevel;
      reconnectDeviceId?: string;
      expiresInMinutes?: number;
      grants?: Array<{ scope: string; roles: string[]; level?: GrantLevel }>;
      groups?: string[];
    }) {
      return request<{ pairing: { id: string; secret: string } }>(
        "POST",
        "/devices/pair",
        input,
      );
    },
    redeemPairing(secret: string) {
      return request<{ device: DeviceInfo }>("POST", "/devices/pair/redeem", {
        secret,
      });
    },
    deletePairing(id: string) {
      return request<void>("DELETE", `/devices/pair/${encode(id)}`);
    },
    updateDevice(
      id: string,
      input: { label?: string; revoked?: boolean; grants?: unknown },
    ) {
      return request<{ device: DeviceInfo }>(
        "PATCH",
        `/devices/${encode(id)}`,
        input,
      );
    },
    deleteDevice(id: string) {
      return request<void>("DELETE", `/devices/${encode(id)}`);
    },
    updateCurrentDevice(input: { label: string }) {
      return request<{ device: DeviceInfo }>("PATCH", "/device", input);
    },
    forgetDevice() {
      return request<void>("DELETE", "/device");
    },
    listScopeGrants(scope: string) {
      return request<{
        grants: Array<{
          subject: string;
          scope: string;
          roles: string[];
          level: GrantLevel;
          lockedRoles?: string[];
          partiallyLockedRoles?: string[];
          inheritedRoles?: string[];
        }>;
      }>("GET", "/grants", undefined, { scope });
    },
    listSubjectGrants(subject: string) {
      return request<{
        grants: Array<{ scope: string; roles: string[]; level: GrantLevel }>;
      }>("GET", "/grants", undefined, { subject });
    },
    setGrant(input: {
      subject: string;
      scope: string;
      roles: string[];
      level?: GrantLevel;
    }) {
      return request<{ ok: true }>("PUT", "/grants", input);
    },
    listLocks() {
      return request<{ locks: AccessLock[] }>("GET", "/locks");
    },
    createLock(input: AccessLockInput) {
      return request<{ lock: AccessLock }>("POST", "/locks", input);
    },
    deleteLock(id: string) {
      return request<void>("DELETE", `/locks/${encode(id)}`);
    },
    listGroups(query?: { q?: string; offset?: number; limit?: number }) {
      return request<Page<ListedGroupInfo>>("GET", "/groups", undefined, query);
    },
    getGroup(id: string) {
      return request<{ group: ListedGroupInfo }>(
        "GET",
        `/groups/${encode(id)}`,
      );
    },
    createGroup(name: string) {
      return request<{ group: GroupInfo }>("POST", "/groups", { name });
    },
    updateGroup(
      id: string,
      input: {
        name?: string;
        addMembers?: string[];
        removeMembers?: string[];
      },
    ) {
      return request<{ group: GroupInfo }>(
        "PATCH",
        `/groups/${encode(id)}`,
        input,
      );
    },
    deleteGroup(id: string) {
      return request<void>("DELETE", `/groups/${encode(id)}`);
    },
  };
}

export type AuthClient = ReturnType<typeof createAuthClient>;
