import { createHash, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";
import type { IncomingMessage } from "node:http";
import { syncRepoWithRemote } from "@musicociel/git-server";
import { mergeAdminRepositories } from "./admin-merge.js";
import type { PeerRole, PeerVenueConfig } from "./config.js";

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
  /** Tells a managed library from an earlier one of that name; absent for a `--lib` one. */
  createdAt?: string;
}

/** Part of a library's sync URL, so that it never reaches a later one of that name. */
export function peerLibraryVersion(library: { createdAt?: string }): string {
  return library.createdAt ?? "-";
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

function parseAllowedIps(entries: string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const [address = "", prefix, ...rest] = entry.trim().split("/");
    const version = isIP(address);
    const type = version === 6 ? "ipv6" : "ipv4";
    const bits = prefix === undefined ? undefined : Number(prefix);
    if (
      !version ||
      rest.length ||
      (prefix !== undefined && !/^\d+$/u.test(prefix)) ||
      (bits !== undefined && bits > (version === 6 ? 128 : 32))
    )
      throw new Error(`Invalid allowedIps entry: "${entry}"`);
    if (bits === undefined) list.addAddress(address, type);
    else list.addSubnet(address, bits, type);
  }
  return list;
}

/** Returns the id of the venue sending a request, or the HTTP status that refuses it. */
export type PeerAuthenticator = (req: IncomingMessage) => string | 401 | 403;

export function createPeerAuthenticator(
  peers: readonly PeerVenueConfig[],
  ownId?: string,
): PeerAuthenticator {
  const ids = [...peers.map(({ id }) => id), ...(ownId ? [ownId] : [])];
  if (new Set(ids).size !== ids.length)
    throw new Error("Each peer must have a different id");
  const venues = peers.map(({ id, tokenHash, allowedIps }) => ({
    id,
    hash: Buffer.from(tokenHash, "hex"),
    allowed: allowedIps && parseAllowedIps(allowedIps),
  }));
  const hashes = new Set(peers.map((peer) => peer.tokenHash.toLowerCase()));
  if (hashes.size !== peers.length)
    throw new Error("Each peer must have a different token");
  return (req) => {
    const token = /^Bearer (.+)$/u.exec(req.headers.authorization ?? "")?.[1];
    if (!token) return 401;
    const hash = createHash("sha256").update(token).digest();
    const venue = venues.find((known) => timingSafeEqual(known.hash, hash));
    if (!venue) return 401;
    if (venue.allowed) {
      // Never X-Forwarded-For: a client connecting directly could forge it.
      const address = (req.socket.remoteAddress ?? "")
        .replace(/^::ffff:(?=\d+\.)/iu, "")
        .replace(/%.*$/u, "");
      const version = isIP(address);
      if (
        !version ||
        !venue.allowed.check(address, version === 6 ? "ipv6" : "ipv4")
      )
        return 403;
    }
    return venue.id;
  };
}

export interface PeerSyncServiceOptions {
  peerId: string;
  primaryUrl: string;
  allowHttp?: boolean | undefined;
  token: string;
  syncIntervalSec: number;
  adminDir: string;
  /** The same library here, not just one of the same name. */
  getLibraryDir: (library: PeerManifestLibrary) => string | undefined;
  /** Loads whatever the admin repository now contains. */
  applyAdminChanges: () => Promise<void>;
  onLibraryUpdated: (name: string, result: PeerSyncOutcome) => Promise<void>;
}

export interface PeerSyncService {
  syncNow(): Promise<PeerSyncStatus>;
  scheduleSync(): void;
  getStatus(): PeerSyncStatus;
  /** Resolves once no sync is writing to the repositories any more. */
  stop(): Promise<void>;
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

export function validatePrimaryUrl(
  primaryUrl: string,
  allowHttp = false,
): string {
  const parsed = new URL(primaryUrl);
  if (parsed.protocol === "https:") {
    return (parsed.origin + parsed.pathname).replace(/\/+$/u, "");
  }
  if (
    parsed.protocol === "http:" &&
    (allowHttp || isLoopbackHost(parsed.hostname))
  ) {
    return (parsed.origin + parsed.pathname).replace(/\/+$/u, "");
  }
  throw new Error(
    `peer.primaryUrl must use https:// for non-loopback hosts, or set peer.allowHttp inside an encrypted tunnel (got "${primaryUrl}")`,
  );
}

export function createPeerSyncService(
  options: PeerSyncServiceOptions,
): PeerSyncService {
  const baseUrl = validatePrimaryUrl(options.primaryUrl, options.allowHttp);
  const authHeader = `Authorization: Bearer ${options.token}`;

  let status: PeerSyncStatus = {
    role: "local",
    id: options.peerId,
    connected: false,
    conflicts: [],
  };
  let stopped = false;
  const abort = new AbortController();
  let activeSync: Promise<PeerSyncStatus> | undefined;
  let queuedSync: Promise<PeerSyncStatus> | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  async function runSync(): Promise<PeerSyncStatus> {
    try {
      try {
        await syncRepoWithRemote(options.adminDir, {
          remoteUrl: `${baseUrl}/api/peer/git/admin`,
          authHeader,
          peerId: options.peerId,
          signal: abort.signal,
          mergeFiles: (base, ours, theirs) =>
            mergeAdminRepositories(base, ours, theirs, options.peerId),
        });
      } finally {
        await options.applyAdminChanges();
      }

      const res = await fetch(`${baseUrl}/api/peer/manifest`, {
        headers: { Authorization: `Bearer ${options.token}` },
        signal: abort.signal,
      });
      if (!res.ok) {
        throw new Error(`Peer manifest returned HTTP ${String(res.status)}`);
      }
      const manifest = (await res.json()) as PeerManifest;

      const nextConflicts = [...status.conflicts];
      const errors: string[] = [];
      for (const lib of manifest.libraries) {
        if (stopped) break;
        const remoteUrl = `${baseUrl}/api/peer/git/libraries/${encodeURIComponent(lib.name)}/${encodeURIComponent(peerLibraryVersion(lib))}`;
        const dir = options.getLibraryDir(lib);
        if (!dir) continue;
        try {
          const result = await syncRepoWithRemote(dir, {
            remoteUrl,
            authHeader,
            peerId: options.peerId,
            signal: abort.signal,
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
        } catch (error) {
          // One library must not keep the others from syncing.
          errors.push(
            `${lib.name}: ${sanitizePeerError(error, options.token)}`,
          );
        }
      }

      status = {
        role: "local",
        id: options.peerId,
        connected: true,
        lastSyncedAt: new Date().toISOString(),
        conflicts: nextConflicts.slice(-20),
        ...(errors.length ? { lastError: errors.join("\n") } : {}),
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
    if (stopped || debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void syncNow();
    }, 50);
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
    async stop() {
      stopped = true;
      abort.abort();
      clearInterval(timer);
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      await (queuedSync ?? activeSync)?.catch(() => undefined);
    },
  };
}
