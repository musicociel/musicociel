import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../src/client/lib/api.js";
import {
  canStartLocalSessions,
  canStartRemoteSessions,
} from "../src/client/lib/session-availability.js";

function config(overrides: {
  sessions?: boolean;
  superuser?: boolean;
  roles?: string[];
  localSessions?: boolean;
}): ApiConfig {
  return {
    features: {
      account: true,
      sessions: overrides.sessions === false ? false : { urls: [] },
      localFiles: true,
      browserLibraries: true,
      localSessions: overrides.localSessions ?? true,
    },
    isAdmin: overrides.superuser ?? false,
    needsBootstrap: false,
    mail: false,
    oidcProviders: [],
    roles: {
      server: overrides.roles ?? [],
      libraries: {},
      displayGroups: {},
    },
    displayGroups: [],
    superuser: overrides.superuser ?? false,
    canManageAccess: false,
  };
}

describe("session availability", () => {
  it("allows remote sessions for permitted users while the server is reachable", () => {
    expect(
      canStartRemoteSessions(config({ roles: ["createSessions"] }), "online"),
    ).toBe(true);
    expect(canStartRemoteSessions(config({ superuser: true }), "unknown")).toBe(
      true,
    );
  });

  it("rejects remote sessions without the feature, permission, or server", () => {
    expect(
      canStartRemoteSessions(config({ roles: ["createSessions"] }), "offline"),
    ).toBe(false);
    expect(canStartRemoteSessions(config({}), "online")).toBe(false);
    expect(
      canStartRemoteSessions(
        config({ sessions: false, roles: ["createSessions"] }),
        "online",
      ),
    ).toBe(false);
  });

  it("allows local sessions by default and honors the feature flag", () => {
    expect(canStartLocalSessions(undefined)).toBe(true);
    expect(canStartLocalSessions(config({ localSessions: false }))).toBe(false);
  });
});
