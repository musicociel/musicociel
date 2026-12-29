import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../src/client/lib/api.js";
import {
  canStartLocalSessions,
  canStartRemoteSessions,
} from "../src/client/lib/session-availability.js";

function config(overrides: {
  sessions?: boolean;
  superuser?: boolean;
  rights?: string[];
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
    allowPublicLibraries: false,
    allowGitAccess: false,
    mail: false,
    oidcProviders: [],
    roles: { server: [], libraries: {}, displayGroups: {} },
    displayGroups: [],
    superuser: overrides.superuser ?? false,
    canManageAccess: false,
    rights: {
      server: overrides.rights ?? [],
      libraries: {},
      displayGroups: {},
    },
  };
}

describe("session availability", () => {
  it("allows remote sessions for permitted users while the server is reachable", () => {
    expect(
      canStartRemoteSessions(config({ rights: ["createSessions"] }), "online"),
    ).toBe(true);
    expect(canStartRemoteSessions(config({ superuser: true }), "unknown")).toBe(
      true,
    );
  });

  it("rejects remote sessions without the feature, permission, or server", () => {
    expect(
      canStartRemoteSessions(config({ rights: ["createSessions"] }), "offline"),
    ).toBe(false);
    expect(canStartRemoteSessions(config({}), "online")).toBe(false);
    expect(
      canStartRemoteSessions(
        config({ sessions: false, rights: ["createSessions"] }),
        "online",
      ),
    ).toBe(false);
  });

  it("allows local sessions by default and honors the feature flag", () => {
    expect(canStartLocalSessions(undefined)).toBe(true);
    expect(canStartLocalSessions(config({ localSessions: false }))).toBe(false);
  });
});
