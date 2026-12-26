import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import {
  cloneRepoFromRemote,
  syncRepoWithRemote,
} from "@musicociel/git-server";
import type { PeerRole } from "./config.js";

export type PeerSyncOutcome =
  | { status: "up-to-date"; head: string }
  | { status: "updated"; head: string }
  | { status: "pushed"; head: string }
  | { status: "merged"; head: string }
  | { status: "conflict"; head: string; conflictBranch: string };

export interface PeerManifestLibrary {
  name: string;
  head: string;
  public: boolean;
}

export interface PeerManifest {
  adminHead: string;
  libraries: PeerManifestLibrary[];
}

export interface PeerConflict {
  library: string;
  branch: string;
  at: string;
}

export interface PeerSyncStatus {
  role: PeerRole;
  id: string;
  connected: boolean;
  lastSyncedAt?: string;
  lastError?: string;
  conflicts: PeerConflict[];
}

export function verifyPeerToken(
  req: IncomingMessage,
  expectedToken: string | undefined,
): boolean {
  if (!expectedToken) return false;
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return false;
  const provided = auth.slice(7).trim();
  if (!provided) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expectedToken).digest();
  return timingSafeEqual(a, b);
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isLocalReadOnlyAuthMutation(
  method: string | undefined,
  pathname: string,
): boolean {
  if (!method || !WRITE_METHODS.has(method.toUpperCase())) return false;
  const normalized = pathname.replace(/\/+/gu, "/").replace(/\/$/u, "") || "/";

  // Ephemeral local Guest Pass Links, login/logout, and link redemption stay allowed offline.
  if (
    normalized === "/api/auth/passes" ||
    normalized.startsWith("/api/auth/passes/") ||
    normalized === "/api/auth/login" ||
    normalized === "/api/auth/logout" ||
    normalized === "/api/auth/pass/redeem" ||
    normalized === "/api/auth/passes/redeem"
  ) {
    return false;
  }

  // Live casting to Display Groups stays allowed offline.
  if (/^\/api\/display-groups\/[^/]+\/cast$/u.test(normalized)) {
    return false;
  }

  // Permanent auth & identity mutations require the primary server.
  if (
    normalized === "/api/auth/signup" ||
    normalized === "/api/auth/users" ||
    normalized.startsWith("/api/auth/users/") ||
    normalized === "/api/auth/groups" ||
    normalized.startsWith("/api/auth/groups/") ||
    normalized === "/api/auth/grants" ||
    normalized.startsWith("/api/auth/grants/") ||
    normalized === "/api/auth/clients" ||
    normalized.startsWith("/api/auth/clients/") ||
    normalized === "/api/auth/pairings" ||
    normalized.startsWith("/api/auth/pairings/") ||
    normalized === "/api/auth/invites" ||
    normalized.startsWith("/api/auth/invites/") ||
    normalized === "/api/auth/pats" ||
    normalized.startsWith("/api/auth/pats/") ||
    normalized === "/api/auth/tokens" ||
    normalized.startsWith("/api/auth/tokens/") ||
    normalized === "/api/auth/settings" ||
    normalized.startsWith("/api/auth/settings/") ||
    normalized === "/api/auth/account" ||
    normalized.startsWith("/api/auth/account/") ||
    normalized === "/api/display-groups" ||
    normalized.startsWith("/api/display-groups/")
  ) {
    return true;
  }

  // Managed library creation/deletion/visibility changes require the primary server.
  if (
    normalized === "/api/libraries" ||
    /^\/api\/libraries\/[^/]+$/u.test(normalized)
  ) {
    return true;
  }

  return false;
}

export interface PeerSyncServiceOptions {
  peerId: string;
  primaryUrl: string;
  token: string;
  syncIntervalSec: number;
  adminDir: string;
  librariesRoot: string;
  hasLibrary: (name: string) => boolean;
  getLibraryDir: (name: string) => string | undefined;
  onAdminUpdated: () => Promise<void>;
  onLibraryAdded: (entry: PeerManifestLibrary, dir: string) => Promise<void>;
  onLibraryUpdated: (name: string, result: PeerSyncOutcome) => Promise<void>;
}

export interface PeerSyncService {
  syncNow(): Promise<PeerSyncStatus>;
  scheduleSync(): void;
  getStatus(): PeerSyncStatus;
  stop(): void;
}

export function sanitizePeerError(error: unknown, token?: string): string {
  let message = error instanceof Error ? error.message : String(error);
  if (token) {
    message = message.split(token).join("[REDACTED]");
  }
  return message.replace(/Bearer\s+\S+/giu, "Bearer [REDACTED]");
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  );
}

export function validatePrimaryUrl(primaryUrl: string): string {
  const parsed = new URL(primaryUrl);
  if (parsed.protocol === "https:") {
    return (parsed.origin + parsed.pathname).replace(/\/+$/u, "");
  }
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
    return (parsed.origin + parsed.pathname).replace(/\/+$/u, "");
  }
  throw new Error(
    `peer.primaryUrl must use https:// for non-loopback hosts (got "${primaryUrl}")`,
  );
}

export function createPeerSyncService(
  options: PeerSyncServiceOptions,
): PeerSyncService {
  const baseUrl = validatePrimaryUrl(options.primaryUrl);
  const authHeader = `Authorization: Bearer ${options.token}`;

  let status: PeerSyncStatus = {
    role: "local",
    id: options.peerId,
    connected: false,
    conflicts: [],
  };
  let stopped = false;
  let activeSync: Promise<PeerSyncStatus> | undefined;
  let queuedSync: Promise<PeerSyncStatus> | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  async function runSync(): Promise<PeerSyncStatus> {
    try {
      const res = await fetch(`${baseUrl}/api/peer/manifest`, {
        headers: { Authorization: `Bearer ${options.token}` },
      });
      if (!res.ok) {
        throw new Error(`Peer manifest returned HTTP ${String(res.status)}`);
      }
      const manifest = (await res.json()) as PeerManifest;

      const adminResult = await syncRepoWithRemote(options.adminDir, {
        remoteUrl: `${baseUrl}/api/peer/git/_admin`,
        authHeader,
        mode: "read-only",
        peerId: options.peerId,
      });
      if (adminResult.status === "updated") {
        await options.onAdminUpdated();
      }

      const nextConflicts = [...status.conflicts];
      for (const lib of manifest.libraries) {
        if (stopped) break;
        if (
          !/^[a-zA-Z0-9._-]+$/u.test(lib.name) ||
          lib.name === "." ||
          lib.name === ".."
        ) {
          continue;
        }
        const remoteUrl = `${baseUrl}/api/peer/git/libraries/${encodeURIComponent(lib.name)}`;
        if (!options.hasLibrary(lib.name)) {
          const targetDir = join(options.librariesRoot, lib.name);
          await cloneRepoFromRemote(targetDir, { remoteUrl, authHeader });
          await options.onLibraryAdded(lib, targetDir);
          continue;
        }
        const dir = options.getLibraryDir(lib.name);
        if (!dir) continue;
        const result = await syncRepoWithRemote(dir, {
          remoteUrl,
          authHeader,
          mode: "bidirectional",
          peerId: options.peerId,
        });
        if (result.status === "conflict") {
          nextConflicts.push({
            library: lib.name,
            branch: result.conflictBranch,
            at: new Date().toISOString(),
          });
        }
        if (result.status !== "up-to-date") {
          await options.onLibraryUpdated(lib.name, result);
        }
      }

      status = {
        role: "local",
        id: options.peerId,
        connected: true,
        lastSyncedAt: new Date().toISOString(),
        conflicts: nextConflicts.slice(-20),
      };
    } catch (error) {
      status = {
        ...status,
        connected: false,
        lastError: sanitizePeerError(error, options.token),
      };
    }
    return { ...status, conflicts: [...status.conflicts] };
  }

  async function syncNow(): Promise<PeerSyncStatus> {
    if (stopped) return { ...status, conflicts: [...status.conflicts] };
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    if (activeSync) {
      if (!queuedSync) {
        queuedSync = activeSync.then(() => {
          queuedSync = undefined;
          return stopped
            ? { ...status, conflicts: [...status.conflicts] }
            : syncNow();
        });
      }
      return queuedSync;
    }
    activeSync = runSync().finally(() => {
      activeSync = undefined;
    });
    return activeSync;
  }

  function scheduleSync(): void {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void syncNow();
    }, 300);
    debounceTimer.unref?.();
  }

  const intervalMs = Math.max(5, options.syncIntervalSec) * 1000;
  const timer = setInterval(() => {
    void syncNow();
  }, intervalMs);
  timer.unref?.();

  return {
    syncNow,
    scheduleSync,
    getStatus: () => ({ ...status, conflicts: [...status.conflicts] }),
    stop() {
      stopped = true;
      clearInterval(timer);
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
    },
  };
}
