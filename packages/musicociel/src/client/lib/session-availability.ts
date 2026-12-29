import type { ApiConfig } from "./api.js";

export type ServerConnectivity = "unknown" | "online" | "offline";

export function canStartRemoteSessions(
  apiConfig: ApiConfig | undefined,
  serverConnectivity: ServerConnectivity,
): boolean {
  return Boolean(
    apiConfig?.features.sessions &&
    (apiConfig.superuser ||
      apiConfig.rights.server.includes("createSessions")) &&
    serverConnectivity !== "offline",
  );
}

export function canStartLocalSessions(
  apiConfig: ApiConfig | undefined,
): boolean {
  return apiConfig?.features.localSessions ?? true;
}
