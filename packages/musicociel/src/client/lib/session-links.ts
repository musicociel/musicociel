import { appLink } from "../../core/app-link.js";

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1")
    return true;
  const ipv4 = host.split(".");
  if (ipv4.length === 4 && ipv4[0] === "127") return true;
  return host.startsWith("::ffff:127.");
}

export type LinkDisplayMode = "projector" | "obs";

export function buildAccessLinkUrl(
  secret: string,
  locationOrigin: string,
  hostname: string,
  serverBaseUrl?: string,
  display?: LinkDisplayMode,
): string {
  const origin =
    isLoopbackHostname(hostname) && serverBaseUrl
      ? serverBaseUrl
      : locationOrigin;
  const query = new URLSearchParams({ p: secret });
  if (display) query.set("display", display);
  return `${origin.replace(/\/+$/u, "")}/auth/join?${query.toString()}`;
}

export function usableServerUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const urls = new Set<string>();
  for (const candidate of value) {
    if (typeof candidate !== "string") continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === "http:" && url.pathname === "/")
        urls.add(url.origin);
    } catch {
      continue;
    }
  }
  return [...urls];
}

export function preferredServerUrl(value: unknown, locationOrigin: string) {
  const urls = usableServerUrls(value);
  return (
    urls.find((url) => !isLoopbackHostname(new URL(url).hostname)) ??
    urls[0] ??
    locationOrigin
  );
}

export function onlyLoopbackServerUrls(urls: string[]): boolean {
  return (
    urls.length > 0 &&
    urls.every((url) => {
      try {
        return isLoopbackHostname(new URL(url).hostname);
      } catch {
        return false;
      }
    })
  );
}

export interface NewSessionRequest {
  local: boolean;
  library?: string;
  setlist?: string;
  title?: string;
}

export function newSessionLink(
  base: string,
  { local, library, setlist, title }: NewSessionRequest,
): string {
  const name = title?.trim();
  return appLink(base, local ? "/session/local:new" : "/session/new", {
    ...(library && setlist ? { library, setlist } : {}),
    ...(name ? { title: name } : {}),
  });
}
