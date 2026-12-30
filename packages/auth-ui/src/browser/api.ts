import {
  createAuthClient,
  type AuthRequestReplay,
} from "@musicociel/auth/client";
import { isElevatedUser, safeSameOriginUrl } from "@musicociel/auth";
import { writable } from "svelte/store";

const PENDING_ELEVATION_KEY = "musicociel-auth-ui:pending-elevation";

type PendingElevationAction = AuthRequestReplay | { navigate: string };

interface PendingElevation {
  promise: Promise<boolean>;
  resolve: (value: boolean) => void;
}

let pendingElevation: PendingElevation | undefined;
export const elevationChallenge = writable<
  PendingElevationAction | undefined
>();

export const authClient = createAuthClient({
  onElevationRequired: (details) => requestElevation(details),
});

export interface UiRole {
  role: string;
  label: string;
  patAllowed: boolean;
  passAllowed: boolean;
  deviceAllowed: boolean;
  effective: boolean;
  implies?: string[];
}

export interface UiScope {
  scope: string;
  label: string;
  roles: UiRole[];
  orderedRoles: string[];
  flatRoles: string[];
  manageRole?: string;
  canManage: boolean;
}

export interface UiConfig {
  user?: {
    id: string;
    name: string;
    email?: string;
    emailVerified?: boolean;
    localUsername?: string;
    identities: Array<{
      provider: string;
      subject: string;
      username?: string;
      email?: string;
    }>;
    groups: string[];
    elevatedUntil?: string;
  };
  device?: { id: string; code: string; label: string };
  passes: Array<{ linkId: string; label: string; expires: string }>;
  providers: Array<{ id: string; name: string; signInAllowed?: boolean }>;
  passwordResetAvailable?: boolean;
  publicLocalSignup?: boolean;
  passwordPolicy?: {
    minLength: number;
    requireLowercase: boolean;
    requireUppercase: boolean;
    requireDigit: boolean;
    requireSymbol: boolean;
  };
  canUseLocalPassword?: boolean;
  isAdmin: boolean;
  canManageAnyScope: boolean;
  scopes: UiScope[];
  patScopes: Array<{ scope: string; label: string; roles: UiRole[] }>;
}

export interface Bootstrap {
  page:
    | "login"
    | "join"
    | "account"
    | "access"
    | "access-locks"
    | "users"
    | "groups"
    | "devices"
    | "invites"
    | "temporary-access"
    | "tokens";
  path: string;
  query: Record<string, string>;
  locale: string;
  branding: {
    name: string;
    logoUrl?: string;
    homeUrl?: string;
    themeStorageKey?: string;
    localeStorageKey?: string;
  };
  locales?: string[];
  messages: Record<string, unknown>;
}

export function bootstrap(): Bootstrap {
  const element = document.getElementById("auth-ui-bootstrap");
  return JSON.parse(element?.textContent ?? "{}") as Bootstrap;
}

export function preferredLocale(boot: Bootstrap): string {
  const key = boot.branding.localeStorageKey;
  const stored = key ? localStorage.getItem(key) : null;
  return stored && boot.locales?.includes(stored) ? stored : boot.locale;
}

export async function loadUiConfig(locale?: string): Promise<UiConfig> {
  const suffix = locale ? `?locale=${encodeURIComponent(locale)}` : "";
  const response = await fetch(`/api/auth/ui/config${suffix}`, {
    cache: "no-store",
  });
  if (!response.ok) throw new Error("config_failed");
  return (await response.json()) as UiConfig;
}

export async function apiError(error: unknown): Promise<string> {
  if (error instanceof Error && error.message) return error.message;
  return "request_failed";
}

function requestElevation(details: PendingElevationAction): Promise<boolean> {
  if (pendingElevation) return pendingElevation.promise;
  sessionStorage.setItem(PENDING_ELEVATION_KEY, JSON.stringify(details));
  let resolvePromise!: (value: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    resolvePromise = resolve;
  });
  pendingElevation = { promise, resolve: resolvePromise };
  elevationChallenge.set(details);
  return promise;
}

export async function elevateThenNavigate(
  href: string,
  user: UiConfig["user"],
): Promise<void> {
  if (isElevatedUser(user)) {
    window.location.assign(href);
    return;
  }
  if (await requestElevation({ navigate: href })) {
    window.location.assign(href);
  }
}

export function completeElevation(success: boolean): void {
  sessionStorage.removeItem(PENDING_ELEVATION_KEY);
  elevationChallenge.set(undefined);
  const pending = pendingElevation;
  pendingElevation = undefined;
  pending?.resolve(success);
}

export async function authUiFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status !== 403) return response;
  let error: string | undefined;
  try {
    const body = (await response.clone().json()) as { error?: string };
    error = body.error;
  } catch {
    return response;
  }
  if (error !== "elevation_required") return response;
  const url = new URL(input, window.location.origin);
  let body: unknown;
  if (typeof init?.body === "string") {
    try {
      body = JSON.parse(init.body) as unknown;
    } catch {
      body = undefined;
    }
  }
  const approved = await requestElevation({
    method: init?.method ?? "GET",
    path: url.pathname.replace(/^\/api\/auth/u, "") || "/",
    body,
    query: Object.fromEntries(url.searchParams),
  });
  if (!approved) return response;
  return fetch(input, init);
}

export async function replayElevatedRequest(): Promise<boolean> {
  const raw = sessionStorage.getItem(PENDING_ELEVATION_KEY);
  if (!raw) return false;
  sessionStorage.removeItem(PENDING_ELEVATION_KEY);
  try {
    const details = JSON.parse(raw) as PendingElevationAction;
    if ("navigate" in details) {
      const navigate =
        typeof details.navigate === "string"
          ? safeSameOriginUrl(details.navigate)
          : undefined;
      if (!navigate) return false;
      window.location.assign(navigate);
      return true;
    }
    await authClient.replay(details);
    return true;
  } catch {
    return false;
  }
}

export interface JoinInfo {
  valid: boolean;
  label?: string;
  error?: string;
  localSignup?: boolean;
  grants?: Array<{ scope: string; roles: string[] }>;
  oidcProviders?: string[];
}

export async function loadJoinInfo(input: {
  kind: "invite" | "pass" | "device";
  secret: string;
}): Promise<JoinInfo> {
  const response = await fetch("/api/auth/ui/join-info", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) return { valid: false, error: "request_failed" };
  return (await response.json()) as JoinInfo;
}

export async function resolveJoin(input: {
  kind: "invite" | "pass" | "device";
  grants?: Array<{ scope: string; roles: string[] }>;
  deviceId?: string;
  params?: Record<string, string>;
}): Promise<string> {
  const response = await fetch("/api/auth/ui/resolve-join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) return "/";
  const body = (await response.json()) as { redirect?: string };
  return body.redirect ?? "/";
}

const pseudoSubjects = [
  { subject: "anonymous", key: "everyonePublic" },
  { subject: "user", key: "signedInUsers" },
  { subject: "device", key: "pairedDevices" },
  { subject: "pass", key: "temporaryPassHolders" },
] as const;

export function subjectDisplayName(
  item: { subject: string; name: string },
  t: (
    key:
      | "everyonePublic"
      | "signedInUsers"
      | "pairedDevices"
      | "temporaryPassHolders",
  ) => string,
): string {
  const pseudo = pseudoSubjects.find((entry) => entry.subject === item.subject);
  return pseudo ? t(pseudo.key) : item.name;
}

export function subjectSearchQuery(
  query: string,
  t: (
    key:
      | "everyonePublic"
      | "signedInUsers"
      | "pairedDevices"
      | "temporaryPassHolders",
  ) => string,
): string {
  const normalized = query.trim().toLocaleLowerCase();
  const pseudo = pseudoSubjects.find(({ key }) =>
    t(key).trim().toLocaleLowerCase().includes(normalized),
  );
  return pseudo?.subject ?? query;
}

export function formatAuthUiDate(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
}

export function formatAuthUiDateTime(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
