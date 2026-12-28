import { BroadcastLiveChannel } from "@musicociel/live/client";
import type { SessionPlanEntry, SessionState } from "../../protocol/index.js";

export const LOCAL_SESSION_PREFIX = "local:";
export const LOCAL_SONG_COMMIT = "local";
export const LOCAL_SESSIONS_STORAGE_KEY = "musicociel.localSessions.v1";
const STORAGE_KEY = LOCAL_SESSIONS_STORAGE_KEY;

export function isLocalSessionId(room: string | undefined): boolean {
  return Boolean(room && room.startsWith(LOCAL_SESSION_PREFIX));
}

export interface PersistedLocalSession {
  id: string;
  title: string;
  createdAt: string;
  state: SessionState;
  plan: SessionPlanEntry[];
  planVersion: number;
  songTexts: Record<string, string>;
}

export type LocalSessionBroadcastMessage =
  | { type: "update"; session: PersistedLocalSession }
  | { type: "ended"; room: string }
  | { type: "sync_request"; room: string };

export type RemoteOfflineMirrorMessage = {
  type: "mirror";
  room: string;
  plan?: SessionPlanEntry[];
  state?: SessionState;
  songTexts?: Record<string, string>;
};

export function songTextKey(library: string, path: string): string {
  return `${library}\0${path}`;
}

function randomLocalId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
}

function readAll(
  storage: Storage | undefined = globalThis.localStorage,
): Record<string, PersistedLocalSession> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, PersistedLocalSession>)
      : {};
  } catch {
    return {};
  }
}

function writeAll(
  map: Record<string, PersistedLocalSession>,
  storage: Storage | undefined = globalThis.localStorage,
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}

export function listLocalSessions(
  storage: Storage | undefined = globalThis.localStorage,
): PersistedLocalSession[] {
  return Object.values(readAll(storage)).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function getLocalSession(
  id: string,
  storage: Storage | undefined = globalThis.localStorage,
): PersistedLocalSession | undefined {
  return readAll(storage)[id];
}

export function createLocalSession(
  options?: {
    id?: string;
    title?: string;
    state?: SessionState;
    plan?: SessionPlanEntry[];
    songTexts?: Record<string, string>;
  },
  storage: Storage | undefined = globalThis.localStorage,
): PersistedLocalSession {
  const id = options?.id ?? `${LOCAL_SESSION_PREFIX}${randomLocalId()}`;
  const session: PersistedLocalSession = {
    id,
    title: options?.title ?? "",
    createdAt: new Date().toISOString(),
    state: options?.state ?? {},
    plan: options?.plan ?? [],
    planVersion: 1,
    songTexts: options?.songTexts ?? {},
  };
  const all = readAll(storage);
  all[id] = session;
  writeAll(all, storage);
  return session;
}

export function saveLocalSession(
  session: PersistedLocalSession,
  storage: Storage | undefined = globalThis.localStorage,
): void {
  const all = readAll(storage);
  all[session.id] = session;
  writeAll(all, storage);
}

export function endLocalSession(
  id: string,
  storage: Storage | undefined = globalThis.localStorage,
): void {
  const all = readAll(storage);
  delete all[id];
  writeAll(all, storage);
}

export function openLocalSessionChannel(
  room: string,
): BroadcastLiveChannel<LocalSessionBroadcastMessage> {
  return new BroadcastLiveChannel<LocalSessionBroadcastMessage>(
    `musicociel-local-session:${room}`,
  );
}

export function openRemoteOfflineMirrorChannel(
  room: string,
): BroadcastLiveChannel<RemoteOfflineMirrorMessage> {
  return new BroadcastLiveChannel<RemoteOfflineMirrorMessage>(
    `musicociel-remote-mirror:${room}`,
  );
}
