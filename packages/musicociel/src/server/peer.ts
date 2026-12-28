import { createHash, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";
import type { IncomingMessage } from "node:http";
import {
  parseLfsPointer,
  pullLfsObjects,
  pushLfsObjects,
  type LfsSyncFailure,
} from "@musicociel/git-lfs/server";
import {
  listReachableLfsPointers,
  syncRepoWithRemote,
} from "@musicociel/git-server";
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

export interface PeerLfsStore {
  readonly maxObjectBytes?: number;
  has(oid: string): Promise<boolean>;
  stat(oid: string): Promise<{ oid: string; size: number } | undefined>;
  pathFor(oid: string): string;
  writeStream(
    stream: AsyncIterable<Buffer | Uint8Array>,
    options?: {
      expectedOid?: string;
      expectedSize?: number;
      maxBytes?: number;
    },
  ): Promise<{ oid: string; size: number }>;
  writeBuffer(
    bytes: Uint8Array,
    options?: {
      expectedOid?: string;
      expectedSize?: number;
      maxBytes?: number;
    },
  ): Promise<{ oid: string; size: number }>;
}

export interface PeerLocalLibrary {
  dir: string;
  head: () => Promise<string>;
  lfsStore: () => Promise<PeerLfsStore>;
}

export interface PeerSyncServiceOptions {
  peerId: string;
  primaryUrl: string;
  allowHttp?: boolean | undefined;
  token: string;
  syncIntervalSec: number;
  adminDir: string;
  /** The same library here, not just one of the same name. */
  getLibrary: (library: PeerManifestLibrary) => PeerLocalLibrary | undefined;
  /** Loads whatever the admin repository now contains. */
  applyAdminChanges: () => Promise<void>;
  onLibraryUpdated: (name: string, result: PeerSyncOutcome) => Promise<void>;
}

export interface PeerSyncService {
  syncNow(): Promise<PeerSyncStatus>;
  scheduleSync(): void;
  notifyLocalLfsUpload(libraryName: string): void;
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
  const authorization = `Bearer ${options.token}`;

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

  interface LibraryLfsState {
    lastPushedHead?: string;
    lastPulledHead?: string;
    pushedUploadSeq: number;
    pendingUploadPointers: Map<string, { oid: string; size: number }>;
  }
  const lfsStates = new Map<string, LibraryLfsState>();
  const localUploadSeqs = new Map<string, number>();

  function formatLfsFailures(
    libraryName: string,
    direction: "upload" | "download",
    failures: readonly LfsSyncFailure[],
  ): string[] {
    return failures.map(
      ({ oid, message }) =>
        `${libraryName} (LFS ${direction} ${oid.slice(0, 12)}): ${sanitizePeerError(message, options.token)}`,
    );
  }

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
        headers: { Authorization: authorization },
        signal: abort.signal,
      });
      if (!res.ok) {
        throw new Error(`Peer manifest returned HTTP ${String(res.status)}`);
      }
      const manifest = (await res.json()) as PeerManifest;

      const nextConflicts = [...status.conflicts];
      const errors: string[] = [];
      const activeKeys = new Set<string>();
      const syncedLibraries: Array<{
        lib: PeerManifestLibrary;
        key: string;
        local: PeerLocalLibrary;
        remoteUrl: string;
        localHead: string;
        syncedHead: string;
        resultStatus: PeerSyncOutcome["status"];
        pushClean: boolean;
        uploadSeq: number;
      }> = [];

      // Pass 1: upload local LFS objects missing on primary, then sync Git for all libraries.
      for (const lib of manifest.libraries) {
        if (stopped) break;
        const version = peerLibraryVersion(lib);
        const key = `${lib.name}\0${version}`;
        activeKeys.add(key);
        const remoteUrl = `${baseUrl}/api/peer/git/libraries/${encodeURIComponent(lib.name)}/${encodeURIComponent(version)}`;
        const local = options.getLibrary(lib);
        if (!local) continue;

        let state = lfsStates.get(key);
        if (!state) {
          state = { pushedUploadSeq: 0, pendingUploadPointers: new Map() };
          lfsStates.set(key, state);
        }

        try {
          const localHead = await local.head();
          const uploadSeq = localUploadSeqs.get(lib.name) ?? 0;
          const hasPendingUpload = uploadSeq > state.pushedUploadSeq;
          const hasPendingPointers = state.pendingUploadPointers.size > 0;
          let pushClean = !hasPendingPointers;
          const unpushedPointers = new Map<
            string,
            { oid: string; size: number }
          >();

          if (
            localHead !== state.lastPushedHead ||
            hasPendingUpload ||
            hasPendingPointers
          ) {
            const pointersByOid = new Map<
              string,
              { oid: string; size: number }
            >(state.pendingUploadPointers);
            if (localHead !== state.lastPushedHead || hasPendingUpload) {
              const scanned = await listReachableLfsPointers(
                local.dir,
                parseLfsPointer,
                {
                  ref: localHead,
                  // Full scan when a late LFS upload arrived for an already-committed pointer.
                  ...(state.lastPushedHead && !hasPendingUpload
                    ? { sinceCommit: state.lastPushedHead }
                    : {}),
                },
              );
              for (const pointer of scanned) {
                pointersByOid.set(pointer.oid, pointer);
              }
            }
            const pointers = [...pointersByOid.values()];
            pushClean = true;
            if (pointers.length) {
              const store = await local.lfsStore();
              const locallyPresent: Array<{ oid: string; size: number }> = [];
              for (const pointer of pointers) {
                if (await store.has(pointer.oid)) {
                  locallyPresent.push(pointer);
                } else {
                  unpushedPointers.set(pointer.oid, pointer);
                }
              }
              const pushResult = await pushLfsObjects(store, locallyPresent, {
                remoteUrl: `${remoteUrl}/info/lfs`,
                authorization,
                signal: abort.signal,
              });
              for (const failure of pushResult.failed) {
                const pointer = pointersByOid.get(failure.oid);
                if (pointer) unpushedPointers.set(failure.oid, pointer);
              }
              if (pushResult.failed.length) {
                pushClean = false;
                errors.push(
                  ...formatLfsFailures(lib.name, "upload", pushResult.failed),
                );
              } else if (unpushedPointers.size > 0) {
                pushClean = false;
              }
              for (const oid of state.pendingUploadPointers.keys()) {
                if (!unpushedPointers.has(oid)) {
                  state.pendingUploadPointers.delete(oid);
                }
              }
            }
            if (pushClean) {
              state.lastPushedHead = localHead;
              state.pushedUploadSeq = uploadSeq;
            }
          }

          if (stopped) break;
          const result = await syncRepoWithRemote(local.dir, {
            remoteUrl,
            authHeader,
            peerId: options.peerId,
            signal: abort.signal,
          });
          if (result.status === "conflict") {
            for (const pointer of unpushedPointers.values()) {
              state.pendingUploadPointers.set(pointer.oid, pointer);
            }
            nextConflicts.push({
              library: lib.name,
              branch: result.conflictBranch,
              at: new Date().toISOString(),
            });
          }
          if (result.status !== "up-to-date") {
            await options.onLibraryUpdated(lib.name, result);
          }
          syncedLibraries.push({
            lib,
            key,
            local,
            remoteUrl,
            localHead,
            syncedHead: result.head,
            resultStatus: result.status,
            pushClean,
            uploadSeq,
          });
        } catch (error) {
          if (stopped || abort.signal.aborted) break;
          // One library must not keep the others from syncing.
          errors.push(
            `${lib.name}: ${sanitizePeerError(error, options.token)}`,
          );
        }
      }

      // Pass 2: download missing remote LFS objects for all synced libraries.
      let needsFollowUpSync = false;
      for (const entry of syncedLibraries) {
        if (stopped) break;
        const state = lfsStates.get(entry.key);
        if (!state) continue;
        if (
          entry.syncedHead !== entry.localHead &&
          (entry.resultStatus === "pushed" || entry.resultStatus === "merged")
        ) {
          // A local commit or merge landed after Pass 1's scan; re-run Pass 1 to upload any new LFS objects.
          needsFollowUpSync = true;
        }
        if (entry.syncedHead === state.lastPulledHead) continue;
        try {
          const pointers = await listReachableLfsPointers(
            entry.local.dir,
            parseLfsPointer,
            {
              ref: entry.syncedHead,
              ...(state.lastPulledHead
                ? { sinceCommit: state.lastPulledHead }
                : {}),
            },
          );
          if (pointers.length) {
            const store = await entry.local.lfsStore();
            const pullResult = await pullLfsObjects(store, pointers, {
              remoteUrl: `${entry.remoteUrl}/info/lfs`,
              authorization,
              signal: abort.signal,
            });
            if (pullResult.failed.length) {
              errors.push(
                ...formatLfsFailures(
                  entry.lib.name,
                  "download",
                  pullResult.failed,
                ),
              );
              continue;
            }
          }
          state.lastPulledHead = entry.syncedHead;
          if (
            entry.pushClean &&
            (entry.resultStatus === "updated" ||
              entry.resultStatus === "conflict")
          ) {
            state.lastPushedHead = entry.syncedHead;
            state.pushedUploadSeq = entry.uploadSeq;
          }
        } catch (error) {
          if (stopped || abort.signal.aborted) break;
          errors.push(
            `${entry.lib.name}: ${sanitizePeerError(error, options.token)}`,
          );
        }
      }

      if (needsFollowUpSync && !stopped) {
        scheduleSync();
      }

      for (const key of lfsStates.keys()) {
        if (!activeKeys.has(key)) lfsStates.delete(key);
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

  function notifyLocalLfsUpload(libraryName: string): void {
    localUploadSeqs.set(
      libraryName,
      (localUploadSeqs.get(libraryName) ?? 0) + 1,
    );
    scheduleSync();
  }

  const intervalMs = Math.max(5, options.syncIntervalSec) * 1000;
  const timer = setInterval(() => {
    void syncNow();
  }, intervalMs);
  timer.unref?.();

  return {
    syncNow,
    scheduleSync,
    notifyLocalLfsUpload,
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
