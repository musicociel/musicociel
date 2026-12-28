import { LiveClient } from "@musicociel/live/client";
import type { SocketConstructor, SocketMessage } from "@musicociel/live/client";
import type { SessionPlanEntry } from "../../protocol/index.js";
import { apiErrorMessage } from "./api-errors.js";
import * as m from "./paraglide/messages.js";
import { authHeaders } from "./api.js";
import {
  applySessionMessage,
  appendPlanEntryOnce,
  loadSessionSnapshot,
  saveSessionSnapshot,
  sessionSongActions,
} from "./session-state.js";
import {
  getLocalSession,
  isLocalSessionId,
  openLocalSessionChannel,
  saveLocalSession,
  type PersistedLocalSession,
} from "./local-sessions.js";

export const LOCAL_SESSION_RIGHTS = ["host", "operator", "editPlan", "setSong"];

const storageKey = "musicociel.currentSession";
const actionTimeoutMs = 10_000;

export interface CurrentSessionRecord {
  room: string;
  name: string;
  rights: string[];
}

export function refreshCurrentSessionRecord(
  current: CurrentSessionRecord | null,
  update: CurrentSessionRecord,
): CurrentSessionRecord | undefined {
  if (current?.room !== update.room) return undefined;
  return { ...current, name: update.name, rights: update.rights };
}

export function currentSessionRecordAfterJoin(
  current: CurrentSessionRecord | null,
  update: CurrentSessionRecord,
  alreadyJoined: boolean,
): CurrentSessionRecord | undefined {
  return alreadyJoined ? refreshCurrentSessionRecord(current, update) : update;
}

export interface CurrentSessionPlan {
  plan: SessionPlanEntry[];
  liveEntryId?: string;
}

interface ToastDetail {
  message: string;
  href?: string;
  linkLabel?: string;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storageTarget(storage?: StorageLike): StorageLike | undefined {
  return (
    storage ?? (typeof localStorage === "undefined" ? undefined : localStorage)
  );
}

function parseRecord(value: string | null): CurrentSessionRecord | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as CurrentSessionRecord).room !== "string" ||
      typeof (parsed as CurrentSessionRecord).name !== "string" ||
      !Array.isArray((parsed as CurrentSessionRecord).rights) ||
      !(parsed as CurrentSessionRecord).rights.every(
        (right) => typeof right === "string",
      )
    )
      return null;
    return parsed as CurrentSessionRecord;
  } catch {
    return null;
  }
}

function readStoredSession(storage?: StorageLike): CurrentSessionRecord | null {
  try {
    return parseRecord(storageTarget(storage)?.getItem(storageKey) ?? null);
  } catch {
    return null;
  }
}

let currentValue = readStoredSession();
const subscribers = new Set<(value: CurrentSessionRecord | null) => void>();

function publish(value: CurrentSessionRecord | null): void {
  currentValue = value;
  for (const subscriber of subscribers) subscriber(value);
}

export function syncCurrentSessionStorageChange(
  key: string | null,
  value: string | null,
): void {
  if (key === storageKey) publish(parseRecord(value));
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) =>
    syncCurrentSessionStorageChange(event.key, event.newValue),
  );
}

export const currentSessionStore = {
  subscribe(subscriber: (value: CurrentSessionRecord | null) => void) {
    subscribers.add(subscriber);
    subscriber(currentValue);
    return () => {
      subscribers.delete(subscriber);
    };
  },
};

export function getCurrentSession(): CurrentSessionRecord | null {
  return currentValue;
}

export function readCurrentSession(
  storage?: StorageLike,
): CurrentSessionRecord | null {
  return readStoredSession(storage);
}

export function setCurrentSession(
  record: CurrentSessionRecord,
  storage?: StorageLike,
): void {
  const target = storageTarget(storage);
  try {
    target?.setItem(storageKey, JSON.stringify(record));
  } catch (error) {
    void error;
  }
  if (
    !storage ||
    (typeof localStorage !== "undefined" && target === localStorage)
  )
    publish(record);
}

export function clearCurrentSession(
  room?: string,
  storage?: StorageLike,
): void {
  const target = storageTarget(storage);
  const existing = readStoredSession(target);
  if (room && existing?.room && existing.room !== room) return;
  try {
    target?.removeItem(storageKey);
  } catch (error) {
    void error;
  }
  if (
    !storage ||
    (typeof localStorage !== "undefined" && target === localStorage)
  )
    publish(null);
}

export function showCurrentSessionToast(detail: ToastDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ToastDetail>("musicociel:current-session-toast", {
      detail,
    }),
  );
}

export function persistCurrentSessionFollowing(
  room: string,
  storage?: StorageLike,
): void {
  try {
    storageTarget(storage)?.removeItem(`musicociel.viewed.${room}`);
  } catch (error) {
    void error;
  }
}

export function prepareSessionEntryView(
  room: string,
  entryId: string,
  live: boolean,
  storage?: StorageLike,
): string {
  if (live) persistCurrentSessionFollowing(room, storage);
  else
    try {
      storageTarget(storage)?.setItem(
        `musicociel.viewed.${room}`,
        JSON.stringify({ entry: entryId, following: false }),
      );
    } catch (error) {
      void error;
    }
  return `/session/${encodeURIComponent(room)}`;
}

function broadcastLocalSessionUpdate(session: PersistedLocalSession): void {
  try {
    const channel = openLocalSessionChannel(session.id);
    channel.send({ type: "update", session });
    channel.close();
  } catch {
    // BroadcastChannel is unavailable in some test environments; localStorage still persists.
  }
}

export async function validateCurrentSession(): Promise<void> {
  const current = getCurrentSession();
  if (!current) return;
  if (isLocalSessionId(current.room)) {
    const local = getLocalSession(current.room);
    if (!local) {
      clearCurrentSession(current.room);
      return;
    }
    const nextName = local.title || current.name || m.localSession();
    if (
      nextName !== current.name ||
      current.rights.length !== LOCAL_SESSION_RIGHTS.length ||
      !LOCAL_SESSION_RIGHTS.every((right) => current.rights.includes(right))
    ) {
      setCurrentSession({
        room: current.room,
        name: nextName,
        rights: [...LOCAL_SESSION_RIGHTS],
      });
    }
    return;
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  try {
    const response = await fetch("/api/sessions", {
      headers: authHeaders(),
      cache: "no-store",
    });
    if (response.status === 401 || response.status === 403) {
      clearCurrentSession(current.room);
      return;
    }
    if (!response.ok) return;
    const sessions = (await response.json()) as Array<{
      id?: unknown;
      title?: unknown;
      rights?: unknown;
    }>;
    const active = sessions.find(({ id }) => id === current.room);
    if (!active) {
      clearCurrentSession(current.room);
      return;
    }
    setCurrentSession({
      room: current.room,
      name:
        typeof active.title === "string" && active.title
          ? active.title
          : current.name,
      rights: Array.isArray(active.rights)
        ? active.rights.filter(
            (right): right is string => typeof right === "string",
          )
        : current.rights,
    });
  } catch (error) {
    void error;
  }
}

export function isTerminalError(message: SocketMessage): boolean {
  const code =
    typeof message.error === "string"
      ? message.error
      : typeof message.code === "string"
        ? message.code
        : "";
  return [
    "ended",
    "not_found",
    "revoked",
    "access_revoked",
    "access_denied",
  ].includes(code);
}

function persistAcknowledgedSnapshot(
  room: string,
  plan: SessionPlanEntry[],
  joinedState: unknown,
  acknowledgement: SocketMessage,
  joinedPlanVersion?: number,
) {
  const joinedSnapshot = applySessionMessage(
    { plan: [], state: null },
    { type: "joined", plan, state: joinedState },
  );
  const snapshot = applySessionMessage(
    joinedSnapshot,
    acknowledgement as unknown as Record<string, unknown>,
  );
  saveSessionSnapshot(room, snapshot);

  const acknowledgedVersion = (acknowledgement as { planVersion?: unknown })
    .planVersion;
  const planVersion =
    typeof acknowledgedVersion === "number"
      ? acknowledgedVersion
      : joinedPlanVersion;
  if (
    typeof planVersion === "number" &&
    Number.isSafeInteger(planVersion) &&
    planVersion >= 0 &&
    typeof localStorage !== "undefined"
  )
    localStorage.setItem(
      `musicociel.sessionVersion.${room}`,
      String(planVersion),
    );
}

function withJoinedSession<T>(
  room: string,
  onJoined: (
    message: SocketMessage,
    client: LiveClient,
    listen: (handler: (message: SocketMessage) => void) => void,
    finish: (error?: Error, value?: T) => void,
  ) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const client = new LiveClient({
      url: `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
      WebSocket: WebSocket as unknown as SocketConstructor,
      token: () => localStorage.getItem("musicociel.deviceToken") ?? undefined,
    });
    let settled = false;
    let messageHandler: ((message: SocketMessage) => void) | undefined;
    let unsubscribe = () => {};
    const finish = (error?: Error, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      client.close();
      if (error) reject(error);
      else resolve(value as T);
    };
    const timer = setTimeout(
      () => finish(new Error(m.currentSessionTimeout())),
      actionTimeoutMs,
    );
    unsubscribe = client.subscribe((message) => {
      if (message.type === "ended" || isTerminalError(message)) {
        clearCurrentSession(room);
        finish(new Error(m.sessionEnded()));
        return;
      }
      if (message.type === "error") {
        const text = apiErrorMessage(
          typeof message.error === "string"
            ? message.error
            : typeof message.code === "string"
              ? message.code
              : message.message,
          () => m.error(),
        );
        finish(new Error(text));
        return;
      }
      if (message.type === "joined" && message.room === room) {
        try {
          onJoined(
            message,
            client,
            (handler) => {
              messageHandler = handler;
            },
            finish,
          );
        } catch (cause) {
          finish(cause instanceof Error ? cause : new Error(String(cause)));
        }
        return;
      }
      messageHandler?.(message);
    });
    try {
      client.send({ type: "join", room });
    } catch (cause) {
      finish(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}

export function currentSessionPlanFallback(
  currentRoom: string | undefined,
  room: string,
  cachedPlan: CurrentSessionPlan,
): CurrentSessionPlan | undefined {
  return currentRoom === room ? cachedPlan : undefined;
}

export async function loadCurrentSessionPlan(): Promise<
  CurrentSessionPlan | undefined
> {
  const current = getCurrentSession();
  if (!current) return undefined;
  if (isLocalSessionId(current.room)) {
    const local = getLocalSession(current.room);
    if (!local) {
      clearCurrentSession(current.room);
      return undefined;
    }
    return {
      plan: local.plan,
      ...(local.state.entry ? { liveEntryId: local.state.entry } : {}),
    };
  }
  const cached = loadSessionSnapshot(current.room);
  const cachedPlan: CurrentSessionPlan = {
    plan: cached.plan,
    ...(cached.state?.entry ? { liveEntryId: cached.state.entry } : {}),
  };
  if (typeof navigator !== "undefined" && !navigator.onLine) return cachedPlan;
  try {
    return await withJoinedSession(
      current.room,
      (message, _client, _listen, finish) => {
        const plan = Array.isArray(message.plan)
          ? (message.plan as SessionPlanEntry[])
          : [];
        const state =
          message.state && typeof message.state === "object"
            ? (message.state as { entry?: unknown })
            : undefined;
        finish(undefined, {
          plan,
          ...(typeof state?.entry === "string"
            ? { liveEntryId: state.entry }
            : {}),
        });
      },
    );
  } catch {
    return currentSessionPlanFallback(
      getCurrentSession()?.room,
      current.room,
      cachedPlan,
    );
  }
}

export async function loadCurrentSessionEntry(
  library: string,
  path: string,
): Promise<SessionPlanEntry | undefined> {
  const session = await loadCurrentSessionPlan();
  return session?.plan.find(
    (entry) => entry.library === library && entry.path === path,
  );
}

export async function addToCurrentSession(
  song:
    | {
        library: string;
        path: string;
        commit: string;
        title?: string;
        artist?: string;
      }
    | {
        leadsheet: { type: "chordpro" | "opensong"; content: string };
        title?: string;
        artist?: string;
      },
  makeCurrent: boolean,
): Promise<string> {
  const current = getCurrentSession();
  if (!current) throw new Error(m.sessionEnded());
  const newEntry: SessionPlanEntry = {
    id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    ...song,
  };
  if (isLocalSessionId(current.room)) {
    const local = getLocalSession(current.room);
    if (!local) {
      clearCurrentSession(current.room);
      const error = new Error(m.sessionEnded());
      showCurrentSessionToast({ message: error.message });
      throw error;
    }
    const updatedPlan = appendPlanEntryOnce(local.plan, newEntry) ?? local.plan;
    const targetEntryId =
      updatedPlan === local.plan
        ? (("library" in song
            ? local.plan.find(
                (entry) =>
                  entry.library === song.library && entry.path === song.path,
              )?.id
            : undefined) ?? newEntry.id)
        : newEntry.id;
    const updated: PersistedLocalSession = {
      ...local,
      plan: updatedPlan,
      planVersion:
        updatedPlan === local.plan ? local.planVersion : local.planVersion + 1,
      state: makeCurrent
        ? {
            ...local.state,
            entry: targetEntryId,
            slide: { entry: targetEntryId, section: 0 },
          }
        : local.state,
    };
    saveLocalSession(updated);
    broadcastLocalSessionUpdate(updated);
    return prepareSessionEntryView(current.room, targetEntryId, makeCurrent);
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    const error = new Error(m.currentSessionOffline());
    showCurrentSessionToast({ message: error.message });
    throw error;
  }
  try {
    await withJoinedSession<void>(
      current.room,
      (message, client, listen, finish) => {
        const plan = Array.isArray(message.plan)
          ? (message.plan as SessionPlanEntry[])
          : [];
        let acknowledgedPlan = plan;
        const liveEntry =
          message.state && typeof message.state === "object"
            ? (message.state as { entry?: unknown }).entry
            : undefined;
        const joinedPlanVersion =
          typeof message.planVersion === "number"
            ? message.planVersion
            : undefined;
        const actions = sessionSongActions(
          plan,
          typeof liveEntry === "string" ? liveEntry : undefined,
          "library" in song ? song : { library: "", path: "" },
          current.rights,
        );
        if (!actions.addToPlan) {
          finish(new Error(m.currentSessionPermission()));
          return;
        }
        const canSetSong = (rights: readonly string[]) =>
          rights.includes("operator") ||
          rights.includes("host") ||
          rights.includes("setSong");
        if (makeCurrent && !canSetSong(current.rights)) {
          finish(new Error(m.reconnectToMakeCurrent()));
          return;
        }
        const selectEntry = (entryId: string) => {
          if (!canSetSong(current.rights)) {
            finish(new Error(m.reconnectToMakeCurrent()));
            return;
          }
          if (liveEntry === entryId) {
            finish();
            return;
          }
          listen((update) => {
            if (
              update.type === "state" &&
              update.state &&
              typeof update.state === "object" &&
              (update.state as { entry?: unknown }).entry === entryId
            ) {
              persistAcknowledgedSnapshot(
                current.room,
                acknowledgedPlan,
                message.state,
                update,
                joinedPlanVersion,
              );
              finish();
            }
          });
          client.send({
            type: "patchState",
            room: current.room,
            patch: { entry: entryId },
          });
        };
        const updatedPlan = appendPlanEntryOnce(plan, newEntry);
        if (!updatedPlan) {
          if (makeCurrent) selectEntry(newEntry.id);
          else finish();
          return;
        }
        const baseline =
          typeof message.planVersion === "number" ? message.planVersion : 0;
        listen((update) => {
          if (update.type === "plan_conflict") {
            finish(new Error(m.planConflictNotice()));
            return;
          }
          if (
            update.type !== "plan" ||
            typeof update.planVersion !== "number" ||
            update.planVersion <= baseline ||
            !Array.isArray(update.plan) ||
            !update.plan.some(
              (item) =>
                item &&
                typeof item === "object" &&
                (item as SessionPlanEntry).id === newEntry.id,
            )
          )
            return;
          acknowledgedPlan = update.plan as SessionPlanEntry[];
          persistAcknowledgedSnapshot(
            current.room,
            acknowledgedPlan,
            message.state,
            update,
            joinedPlanVersion,
          );
          if (makeCurrent) {
            selectEntry(newEntry.id);
            return;
          }
          finish();
        });
        client.send({
          type: "setPlan",
          room: current.room,
          baseVersion: baseline,
          entries: updatedPlan,
        });
      },
    );
    return prepareSessionEntryView(current.room, newEntry.id, makeCurrent);
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    showCurrentSessionToast({
      message: m.errorDetails({ message: error.message }),
    });
    throw error;
  }
}

export async function makeCurrentInSession(entryId: string): Promise<string> {
  const current = getCurrentSession();
  if (!current) throw new Error(m.sessionEnded());
  if (isLocalSessionId(current.room)) {
    const local = getLocalSession(current.room);
    if (!local) {
      clearCurrentSession(current.room);
      const error = new Error(m.sessionEnded());
      showCurrentSessionToast({ message: error.message });
      throw error;
    }
    if (!local.plan.some((entry) => entry.id === entryId)) {
      const error = new Error(m.error());
      showCurrentSessionToast({ message: error.message });
      throw error;
    }
    if (local.state.entry !== entryId) {
      const updated: PersistedLocalSession = {
        ...local,
        state: {
          ...local.state,
          entry: entryId,
          slide: { entry: entryId, section: 0 },
        },
      };
      saveLocalSession(updated);
      broadcastLocalSessionUpdate(updated);
    }
    return prepareSessionEntryView(current.room, entryId, true);
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    const error = new Error(m.currentSessionOffline());
    showCurrentSessionToast({ message: error.message });
    throw error;
  }
  try {
    if (
      !current.rights.includes("operator") &&
      !current.rights.includes("host") &&
      !current.rights.includes("setSong")
    )
      throw new Error(m.reconnectToMakeCurrent());
    await withJoinedSession<void>(
      current.room,
      (message, client, listen, finish) => {
        const plan = Array.isArray(message.plan)
          ? (message.plan as SessionPlanEntry[])
          : [];
        if (!plan.some((entry) => entry.id === entryId)) {
          finish(new Error(m.error()));
          return;
        }
        const state =
          message.state && typeof message.state === "object"
            ? (message.state as { entry?: unknown })
            : undefined;
        const joinedPlanVersion =
          typeof message.planVersion === "number"
            ? message.planVersion
            : undefined;
        if (state?.entry === entryId) {
          finish();
          return;
        }
        listen((update) => {
          if (
            update.type === "state" &&
            update.state &&
            typeof update.state === "object" &&
            (update.state as { entry?: unknown }).entry === entryId
          ) {
            persistAcknowledgedSnapshot(
              current.room,
              plan,
              message.state,
              update,
              joinedPlanVersion,
            );
            finish();
          }
        });
        client.send({
          type: "patchState",
          room: current.room,
          patch: { entry: entryId },
        });
      },
    );
    return prepareSessionEntryView(current.room, entryId, true);
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    showCurrentSessionToast({
      message: m.errorDetails({ message: error.message }),
    });
    throw error;
  }
}
