import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { LiveParticipant } from "./index.js";

export interface LiveRoomSnapshot {
  id: string;
  created: number;
  title?: string;
  plan: unknown;
  planVersion: number;
  state: unknown;
  lastActivity: number;
}

/**
 * What clients keep to reopen a room on another server, as two signed tokens:
 * the plan is big and rarely changes, the state is small and often does.
 */
export interface SignedRoomParts {
  plan: string;
  state: string;
}

type PlanPart = Omit<LiveRoomSnapshot, "state" | "lastActivity">;

interface StatePart {
  id: string;
  planHash: string;
  state: unknown;
  lastActivity: number;
}

const SIGNED_PART_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A copy of an ended room can stay in use on a server for as long as it is offline. */
const ENDED_ROOM_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Servers that were disconnected can give the same version to different plans. */
function planHash({ plan, planVersion }: PlanPart): string {
  return createHash("sha256")
    .update(JSON.stringify([planVersion, plan]))
    .digest("base64url");
}

const SAFE_ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/u;

function isSafeRoomId(id: unknown): id is string {
  return typeof id === "string" && SAFE_ROOM_ID.test(id);
}

type PersistedRoom = LiveRoomSnapshot;

interface Room extends PersistedRoom {
  sockets: Map<WebSocket, { principal: unknown; participant: LiveParticipant }>;
  participants: Map<string, LiveParticipant>;
}

export type LiveAction =
  | "join"
  | "listParticipants"
  | "end"
  | "setPlan"
  | { type: "patchState"; patch: Record<string, unknown> };

export interface LiveRoomInfo {
  id: string;
  title?: string;
  created: number;
  lastActivity: number;
  participants: number;
  plan: unknown;
  currentEntry?: string;
}

export interface PlanValidationContext {
  principal?: unknown;
  roomId?: string;
  previousPlan?: unknown;
}

export interface LiveServerOptions {
  dataDir: string;
  validatePlan?: (
    plan: unknown,
    context?: PlanValidationContext,
  ) => boolean | void | Promise<boolean | void>;
  validateState?: (state: unknown, plan: unknown) => boolean | Promise<boolean>;
  normalizeState?: (
    state: unknown,
    plan: unknown,
    previousState?: unknown,
  ) => unknown | Promise<unknown>;
  canCreate?: (principal: unknown) => boolean | Promise<boolean>;
  authorize?: (
    principal: unknown,
    roomId: string,
    action: LiveAction,
  ) => boolean | Promise<boolean>;
  participantOf?: (principal: unknown) => { id: string; name: string };
  onCreate?: (principal: unknown, roomId: string) => void | Promise<void>;
  onEnd?: (principal: unknown, roomId: string) => void | Promise<void>;
  principalOf?: (request: IncomingMessage) => unknown | Promise<unknown>;
  now?: () => number;
  heartbeatIntervalMs?: number;
  removeSessionSnapshot?: (path: string) => Promise<void>;
  writeSessionSnapshot?: (path: string, contents: string) => Promise<void>;
  signSnapshot?: (part: keyof SignedRoomParts, value: unknown) => string;
  verifySnapshot?: (
    part: keyof SignedRoomParts,
    token: string,
  ) => { value: unknown; signedAt: number } | undefined;
  onRoomChanged?: (snapshot: LiveRoomSnapshot) => void;
  onRoomEnded?: (roomId: string) => void;
}

export interface LiveServer {
  readonly ready: Promise<void>;
  handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<boolean>;
  refreshAccess(roomId?: string, deviceId?: string): Promise<void>;
  renameParticipant(deviceId: string, name: string): Promise<void>;
  notifyRoom(
    roomId: string,
    type: string,
    predicate?: (principal: unknown) => boolean | Promise<boolean>,
  ): Promise<void>;
  listRooms(filter?: (roomId: string) => boolean): LiveRoomInfo[];
  listParticipants(roomId: string): LiveParticipant[];
  updatePlan(
    roomId: string,
    update: (currentPlan: unknown) => unknown | undefined,
  ): Promise<boolean>;
  getRoomSnapshot(roomId: string): LiveRoomSnapshot | undefined;
  listRoomSnapshots(): LiveRoomSnapshot[];
  applyRemoteSnapshot(snapshot: LiveRoomSnapshot): Promise<boolean>;
  /** Rooms ended lately, with the time: older copies must not bring them back. */
  listEndedRooms(): Record<string, number>;
  /** Resolves to whether this server did not know yet that the room ended. */
  applyRemoteEnd(roomId: string, endedAt?: number): Promise<boolean>;
  close(): Promise<void>;
}

function idToken(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

async function valid(
  callback:
    | ((
        value: unknown,
        context?: PlanValidationContext,
      ) => boolean | void | Promise<boolean | void>)
    | undefined,
  value: unknown,
  context?: PlanValidationContext,
): Promise<boolean> {
  if (!callback) return true;
  return (await callback(value, context)) !== false;
}

function isPersistedRoom(value: unknown): value is PersistedRoom {
  if (!value || typeof value !== "object") return false;
  const room = value as Partial<PersistedRoom>;
  return (
    typeof room.id === "string" &&
    typeof room.created === "number" &&
    Number.isFinite(room.created) &&
    (room.title === undefined || typeof room.title === "string") &&
    typeof room.planVersion === "number" &&
    Number.isFinite(room.planVersion) &&
    typeof room.lastActivity === "number" &&
    Number.isFinite(room.lastActivity) &&
    Object.hasOwn(room, "plan") &&
    Object.hasOwn(room, "state")
  );
}

export async function createLiveServer(
  options: LiveServerOptions,
): Promise<LiveServer> {
  const sessionsDir = join(options.dataDir, "sessions");
  await mkdir(sessionsDir, { recursive: true, mode: 0o700 });
  const removeSessionSnapshot = options.removeSessionSnapshot ?? unlink;
  const rooms = new Map<string, Room>();
  const endingRooms = new Set<string>();
  const endedRoomsPath = join(options.dataDir, "ended-sessions.json");
  const endedRooms = new Map<string, number>();
  let endedRoomsWrite: Promise<void> = Promise.resolve();
  const pendingPersistence = new Map<string, Promise<void>>();
  const lastActivityPersistence = new Map<string, number>();
  const messageQueues = new WeakMap<WebSocket, Promise<void>>();
  const messageQueueDepths = new WeakMap<WebSocket, number>();
  const roomMessageQueues = new Map<string, Promise<void>>();
  let closePromise: Promise<void> | undefined;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    handleProtocols: (protocols) =>
      protocols.has("musicociel") ? "musicociel" : false,
  });
  const now = options.now ?? Date.now;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000;
  const expirationMs = 12 * 60 * 60 * 1000;

  function pruneEndedRooms(): void {
    for (const [id, endedAt] of endedRooms)
      if (now() - endedAt >= ENDED_ROOM_RETENTION_MS) endedRooms.delete(id);
  }

  function saveEndedRooms(): Promise<void> {
    const write = endedRoomsWrite.then(async () => {
      pruneEndedRooms();
      const temporary = `${endedRoomsPath}.${process.pid}.${idToken(6)}.tmp`;
      try {
        await writeFile(
          temporary,
          `${JSON.stringify(Object.fromEntries(endedRooms))}\n`,
          { mode: 0o600 },
        );
        await rename(temporary, endedRoomsPath);
      } catch (cause) {
        await unlink(temporary).catch(() => undefined);
        throw cause;
      }
    });
    endedRoomsWrite = write.catch(() => undefined);
    return write;
  }

  async function loadEndedRooms(): Promise<void> {
    try {
      const stored = JSON.parse(
        await readFile(endedRoomsPath, "utf8"),
      ) as object;
      for (const [id, endedAt] of Object.entries(stored))
        if (typeof endedAt === "number") endedRooms.set(id, endedAt);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
        console.error("Could not read the ended live rooms", cause);
    }
    pruneEndedRooms();
  }

  const ready = (async () => {
    await loadEndedRooms();
    for (const file of await readdir(sessionsDir)) {
      if (!/^[a-zA-Z0-9_-]+\.json$/.test(file)) continue;
      const path = join(sessionsDir, file);
      let stored: unknown;
      let contents: string;
      try {
        contents = await readFile(path, "utf8");
      } catch {
        continue;
      }
      try {
        stored = JSON.parse(contents) as unknown;
      } catch {
        await unlink(path).catch(() => undefined);
        continue;
      }
      if (!isPersistedRoom(stored)) {
        await unlink(path).catch(() => undefined);
        continue;
      }
      if (
        endedRooms.has(stored.id) ||
        now() - stored.lastActivity >= expirationMs
      ) {
        await Promise.resolve()
          .then(() => options.onEnd?.(undefined, stored.id))
          .catch(() => undefined);
        await unlink(path).catch(() => undefined);
        continue;
      }
      rooms.set(stored.id, {
        ...stored,
        sockets: new Map(),
        participants: new Map(),
      });
      lastActivityPersistence.set(stored.id, stored.lastActivity);
    }
  })();

  async function persist(
    room: Room,
    { touchActivity = true }: { touchActivity?: boolean } = {},
  ): Promise<void> {
    if (rooms.get(room.id) !== room || endingRooms.has(room.id)) return;
    const previous = pendingPersistence.get(room.id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolveCurrent) => {
      release = resolveCurrent;
    });
    const queued = previous.catch(() => undefined).then(() => current);
    pendingPersistence.set(room.id, queued);
    await previous.catch(() => undefined);
    try {
      if (rooms.get(room.id) !== room || endingRooms.has(room.id)) return;
      if (!isSafeRoomId(room.id)) return;
      if (touchActivity) room.lastActivity = now();
      const path = join(sessionsDir, `${room.id}.json`);
      const temporary = `${path}.${process.pid}.${idToken(6)}.tmp`;
      const data: PersistedRoom = {
        id: room.id,
        created: room.created,
        ...(room.title ? { title: room.title } : {}),
        plan: room.plan,
        planVersion: room.planVersion,
        state: room.state,
        lastActivity: room.lastActivity,
      };
      try {
        const contents = `${JSON.stringify(data)}\n`;
        if (options.writeSessionSnapshot)
          await options.writeSessionSnapshot(temporary, contents);
        else await writeFile(temporary, contents, { mode: 0o600 });
        if (rooms.get(room.id) !== room) {
          await unlink(temporary).catch(() => undefined);
          return;
        }
        await rename(temporary, path);
        if (rooms.get(room.id) === room)
          lastActivityPersistence.set(room.id, room.lastActivity);
      } catch (cause) {
        await unlink(temporary).catch(() => undefined);
        throw cause;
      }
    } finally {
      release();
      if (pendingPersistence.get(room.id) === queued)
        pendingPersistence.delete(room.id);
    }
  }

  async function persistActivity(room: Room): Promise<void> {
    room.lastActivity = now();
    const lastPersisted = lastActivityPersistence.get(room.id) ?? 0;
    if (room.lastActivity - lastPersisted < 60_000) return;
    const activity = room.lastActivity;
    lastActivityPersistence.set(room.id, activity);
    try {
      await persist(room);
    } catch (cause) {
      if (lastActivityPersistence.get(room.id) === activity) {
        if (lastPersisted) lastActivityPersistence.set(room.id, lastPersisted);
        else lastActivityPersistence.delete(room.id);
      }
      throw cause;
    }
  }

  function send(
    socket: WebSocket,
    type: string,
    fields: Record<string, unknown> = {},
  ): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1024 * 1024) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify({ type, ...fields }));
  }

  function error(socket: WebSocket, code: string, message: string): void {
    send(socket, "error", { code, message });
  }

  async function permitted(
    principal: unknown,
    roomId: string,
    action: LiveAction,
  ): Promise<boolean> {
    return options.authorize
      ? await options.authorize(principal, roomId, action)
      : true;
  }

  function participants(room: Room): LiveParticipant[] {
    return [...room.participants.values()].map((participant) => ({
      ...participant,
    }));
  }

  async function broadcastParticipants(room: Room): Promise<void> {
    const people = participants(room);
    for (const [socket, record] of room.sockets) {
      if (await permitted(record.principal, room.id, "listParticipants"))
        send(socket, "participants", { participants: people });
    }
  }

  function detach(room: Room, socket: WebSocket): boolean {
    const record = room.sockets.get(socket);
    if (!record) return false;
    room.sockets.delete(socket);
    record.participant.connections = Math.max(
      0,
      record.participant.connections - 1,
    );
    record.participant.online = record.participant.connections > 0;
    if (!record.participant.connections)
      room.participants.delete(record.participant.id);
    return true;
  }

  async function detachFromOtherRooms(
    socket: WebSocket,
    keepRoomId?: string,
  ): Promise<void> {
    for (const room of rooms.values()) {
      if (room.id !== keepRoomId && detach(room, socket)) {
        await persist(room);
        await broadcastParticipants(room);
      }
    }
  }

  async function participantFor(principal: unknown): Promise<LiveParticipant> {
    const supplied = options.participantOf?.(principal) ?? {
      id: `guest-${randomUUID()}`,
      name: "Guest",
    };
    if (!supplied.id || !supplied.name)
      throw new Error("Participant identity must include id and name");
    return {
      id: supplied.id,
      name: supplied.name,
      online: true,
      connections: 1,
      ready: false,
    };
  }

  async function activeRoom(
    id: string,
    requester?: WebSocket,
  ): Promise<Room | undefined> {
    const room = rooms.get(id);
    if (!room) return undefined;
    if (endingRooms.has(id)) return room;
    if (now() - room.lastActivity < expirationMs) return room;
    endingRooms.add(room.id);
    try {
      const sockets = [...room.sockets.keys()];
      for (const socket of sockets) send(socket, "ended");
      room.sockets.clear();
      room.participants.clear();
      for (const socket of sockets)
        if (socket !== requester) socket.terminate();
      rooms.delete(room.id);
      lastActivityPersistence.delete(room.id);
      await pendingPersistence.get(room.id)?.catch(() => undefined);
      await unlink(join(sessionsDir, `${room.id}.json`)).catch(() => undefined);
      await options.onEnd?.(undefined, room.id);
    } finally {
      endingRooms.delete(room.id);
    }
    return undefined;
  }

  async function stateForPlan(room: Room, plan: unknown): Promise<unknown> {
    if (room.state === null) return null;
    const state = options.normalizeState
      ? await options.normalizeState(room.state, plan, room.state)
      : room.state;
    return options.validateState && !(await options.validateState(state, plan))
      ? null
      : state;
  }

  async function planMutation(
    room: Room,
    plan: unknown,
    beforePersist?: () => Promise<boolean>,
    principal?: unknown,
  ): Promise<boolean> {
    if (
      !Array.isArray(plan) ||
      !(await valid(options.validatePlan, plan, {
        roomId: room.id,
        previousPlan: room.plan,
        ...(principal === undefined ? {} : { principal }),
      }))
    )
      return false;
    const state = await stateForPlan(room, plan);
    if (beforePersist && !(await beforePersist())) return false;
    const stateChanged = JSON.stringify(state) !== JSON.stringify(room.state);
    const oldPlan = room.plan;
    const oldVersion = room.planVersion;
    const oldState = room.state;
    const oldLastActivity = room.lastActivity;
    const readiness = [...room.participants.values()].map(
      (p) => [p, p.ready] as const,
    );
    for (const participant of room.participants.values())
      participant.ready = false;
    room.plan = plan;
    room.state = state;
    room.planVersion += 1;
    try {
      await persist(room);
    } catch (cause) {
      room.plan = oldPlan;
      room.planVersion = oldVersion;
      room.state = oldState;
      room.lastActivity = oldLastActivity;
      for (const [participant, ready] of readiness) {
        if (ready === undefined) delete participant.ready;
        else participant.ready = ready;
      }
      throw cause;
    }
    for (const participant of room.participants.values())
      participant.ready = false;
    const snap = roomSnapshot(room);
    broadcastToRoom(room, "plan", {
      plan: room.plan,
      planVersion: room.planVersion,
      ...signedParts(snap, "plan", "state"),
    });
    if (stateChanged) {
      broadcastToRoom(room, "state", {
        state: room.state,
        ...signedParts(snap, "state"),
      });
    }
    await broadcastParticipants(room);
    options.onRoomChanged?.(snap);
    return true;
  }

  function roomSnapshot(room: Room): LiveRoomSnapshot {
    return {
      id: room.id,
      created: room.created,
      ...(room.title !== undefined ? { title: room.title } : {}),
      plan: room.plan,
      planVersion: room.planVersion,
      state: room.state,
      lastActivity: room.lastActivity,
    };
  }

  function signedParts(
    { state, lastActivity, ...plan }: LiveRoomSnapshot,
    ...parts: (keyof SignedRoomParts)[]
  ): { snapshot?: Partial<SignedRoomParts> } {
    const sign = options.signSnapshot;
    if (!sign) return {};
    const values: { plan: PlanPart; state: StatePart } = {
      plan,
      state: { id: plan.id, planHash: planHash(plan), state, lastActivity },
    };
    return {
      snapshot: Object.fromEntries(
        parts.map((part) => [part, sign(part, values[part])]),
      ),
    };
  }

  /** The room a client kept, without its state if that belongs to another plan. */
  async function verifiedRoom(
    id: string,
    tokens: unknown,
  ): Promise<LiveRoomSnapshot | undefined> {
    const { plan: planToken, state: stateToken } = (tokens ??
      {}) as Partial<SignedRoomParts>;
    const verify = options.verifySnapshot;
    if (!verify || typeof planToken !== "string") return undefined;
    const fresh = (signedAt: number) =>
      now() - signedAt <= SIGNED_PART_MAX_AGE_MS;
    const signedPlan = verify("plan", planToken);
    const plan = signedPlan?.value as PlanPart | undefined;
    if (!signedPlan || !plan || plan.id !== id) return undefined;
    const signedState =
      typeof stateToken === "string" ? verify("state", stateToken) : undefined;
    const state = signedState?.value as StatePart | undefined;
    if (state?.id === id && state.planHash === planHash(plan))
      // The plan may be older: it was still in use when the state was signed.
      return fresh(signedState!.signedAt)
        ? { ...plan, state: state.state, lastActivity: state.lastActivity }
        : undefined;
    if (!fresh(signedPlan.signedAt)) return undefined;
    const existing = rooms.get(id);
    if (existing && plan.planVersion <= existing.planVersion) return undefined;
    return {
      ...plan,
      state: existing ? await stateForPlan(existing, plan.plan) : null,
      lastActivity: signedPlan.signedAt,
    };
  }

  async function applyRemoteSnapshot(
    snapshot: LiveRoomSnapshot,
  ): Promise<boolean> {
    await ready;
    if (!isPersistedRoom(snapshot) || !isSafeRoomId(snapshot.id)) return false;
    if (endingRooms.has(snapshot.id) || endedRooms.has(snapshot.id))
      return false;
    const existing = rooms.get(snapshot.id);
    if (existing) {
      const planAdvanced = snapshot.planVersion > existing.planVersion;
      const samePlanNewerState =
        snapshot.planVersion === existing.planVersion &&
        snapshot.lastActivity > existing.lastActivity;
      if (!planAdvanced && !samePlanNewerState) return false;
      const stateChanged =
        JSON.stringify(existing.state) !== JSON.stringify(snapshot.state);
      existing.plan = snapshot.plan;
      existing.planVersion = snapshot.planVersion;
      existing.state = snapshot.state;
      existing.lastActivity = Math.max(
        existing.lastActivity,
        snapshot.lastActivity,
      );
      if (snapshot.title !== undefined) existing.title = snapshot.title;
      await persist(existing, { touchActivity: false });
      const updated = roomSnapshot(existing);
      if (planAdvanced) {
        for (const participant of existing.participants.values())
          participant.ready = false;
        broadcastToRoom(existing, "plan", {
          plan: existing.plan,
          planVersion: existing.planVersion,
          ...signedParts(updated, "plan", "state"),
        });
      }
      if (stateChanged || !planAdvanced) {
        broadcastToRoom(existing, "state", {
          state: existing.state,
          ...signedParts(updated, "state"),
        });
      }
      if (planAdvanced) await broadcastParticipants(existing);
      return true;
    }
    const created: Room = {
      ...snapshot,
      sockets: new Map(),
      participants: new Map(),
    };
    rooms.set(created.id, created);
    await persist(created, { touchActivity: false });
    return true;
  }

  async function applyRemoteEnd(
    roomId: string,
    endedAt = now(),
  ): Promise<boolean> {
    await ready;
    if (!isSafeRoomId(roomId)) return false;
    const isNew = !endedRooms.has(roomId);
    if (isNew) {
      endedRooms.set(
        roomId,
        Number.isFinite(endedAt) ? Math.min(endedAt, now()) : now(),
      );
      await saveEndedRooms().catch((cause: unknown) => {
        console.error("Could not save the ended live rooms", cause);
      });
    }
    const room = rooms.get(roomId);
    if (!room) return isNew;
    endingRooms.add(roomId);
    try {
      await pendingPersistence.get(roomId)?.catch(() => undefined);
      await removeSessionSnapshot(join(sessionsDir, `${roomId}.json`)).catch(
        () => undefined,
      );
      if (rooms.get(roomId) === room) {
        broadcastToRoom(room, "ended");
        rooms.delete(roomId);
        room.sockets.clear();
        room.participants.clear();
        lastActivityPersistence.delete(roomId);
      }
      return true;
    } finally {
      endingRooms.delete(roomId);
    }
  }

  function broadcastToRoom(
    room: Room,
    type: string,
    fields: Record<string, unknown> = {},
  ): void {
    for (const socket of room.sockets.keys()) send(socket, type, fields);
  }

  async function onMessage(
    socket: WebSocket,
    principal: unknown,
    raw: Buffer,
  ): Promise<void> {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    } catch {
      error(socket, "invalid_json", "Message must be valid JSON");
      return;
    }
    const type = message.type;
    if (typeof type !== "string") {
      error(socket, "invalid_message", "Message type is required");
      return;
    }
    if (type === "create") {
      if (!(await options.canCreate?.(principal))) {
        error(socket, "forbidden", "This principal cannot create live rooms");
        return;
      }
      const plan = message.plan ?? [];
      if (
        !Array.isArray(plan) ||
        !(await valid(options.validatePlan, plan, { principal }))
      ) {
        error(socket, "invalid_plan", "The plan is invalid");
        return;
      }
      if (!(await options.canCreate?.(principal))) {
        error(socket, "forbidden", "This principal cannot create live rooms");
        return;
      }
      const roomId = randomUUID();
      try {
        await options.onCreate?.(principal, roomId);
        if (!(await permitted(principal, roomId, "join"))) {
          error(socket, "forbidden", "This principal cannot join the room");
          return;
        }
        await detachFromOtherRooms(socket);
        const participant = await participantFor(principal);
        const room: Room = {
          id: roomId,
          created: now(),
          ...(typeof message.title === "string"
            ? { title: message.title }
            : {}),
          plan,
          planVersion: 1,
          state: null,
          lastActivity: now(),
          sockets: new Map([[socket, { principal, participant }]]),
          participants: new Map([[participant.id, participant]]),
        };
        rooms.set(room.id, room);
        try {
          await persist(room);
        } catch (cause) {
          endingRooms.add(room.id);
          for (const member of [...room.sockets.keys()]) detach(room, member);
          room.sockets.clear();
          room.participants.clear();
          if (rooms.get(room.id) === room) rooms.delete(room.id);
          lastActivityPersistence.delete(room.id);
          roomMessageQueues.delete(room.id);
          await pendingPersistence.get(room.id)?.catch(() => undefined);
          await unlink(join(sessionsDir, `${room.id}.json`)).catch(
            () => undefined,
          );
          try {
            await options.onEnd?.(undefined, room.id);
          } catch {
            // Keep the room-creation failure as the reported error.
          } finally {
            endingRooms.delete(room.id);
          }
          throw cause;
        }
        const createdSnap = roomSnapshot(room);
        send(socket, "created", { room: room.id });
        send(socket, "joined", {
          room: room.id,
          plan: room.plan,
          planVersion: room.planVersion,
          state: room.state,
          ...signedParts(createdSnap, "plan", "state"),
          ...((await permitted(principal, room.id, "listParticipants"))
            ? { participants: participants(room) }
            : {}),
        });
        options.onRoomChanged?.(createdSnap);
      } catch {
        error(socket, "internal_error", "Could not create room");
      }
      return;
    }
    if (type === "join") {
      const id = typeof message.room === "string" ? message.room : "";
      let room = await activeRoom(id, socket);
      // Also when the room exists: it may come from someone's older snapshot.
      if (!endingRooms.has(id) && message.snapshot) {
        const verified = await verifiedRoom(id, message.snapshot);
        if (verified && (await permitted(principal, id, "join"))) {
          await applyRemoteSnapshot(verified);
          room = await activeRoom(id, socket);
        }
      }
      if (!room || endingRooms.has(room.id)) {
        error(socket, "not_found", "Room not found");
        return;
      }
      if (!(await permitted(principal, id, "join"))) {
        error(socket, "access_denied", "This device cannot join the room");
        return;
      }
      await detachFromOtherRooms(socket, id);
      detach(room, socket);
      const identity = await participantFor(principal);
      let participant = room.participants.get(identity.id);
      if (!(await permitted(principal, id, "join"))) {
        error(socket, "access_revoked", "Access to this session was revoked");
        socket.close(4003, "access_revoked");
        return;
      }
      if (participant) {
        participant.name = identity.name;
        participant.connections += 1;
        participant.online = true;
      } else {
        participant = identity;
        room.participants.set(participant.id, participant);
      }
      room.sockets.set(socket, { principal, participant });
      await persist(room);
      const canListParticipants = await permitted(
        principal,
        id,
        "listParticipants",
      );
      if (!(await permitted(principal, id, "join"))) {
        if (detach(room, socket)) await persist(room);
        error(socket, "access_revoked", "Access to this session was revoked");
        socket.close(4003, "access_revoked");
        return;
      }
      send(socket, "joined", {
        room: id,
        plan: room.plan,
        planVersion: room.planVersion,
        state: room.state,
        ...signedParts(roomSnapshot(room), "plan", "state"),
        ...(canListParticipants ? { participants: participants(room) } : {}),
      });
      await broadcastParticipants(room);
      return;
    }
    const roomId =
      typeof message.room === "string"
        ? message.room
        : [...rooms.values()].find((item) => item.sockets.has(socket))?.id;
    const room = roomId ? await activeRoom(roomId, socket) : undefined;
    if (room && endingRooms.has(room.id)) {
      error(socket, "room_ending", "The room is being ended");
      return;
    }
    if (type === "ping") {
      if (room && room.sockets.has(socket)) await persistActivity(room);
      send(socket, "pong", { t0: message.t0, serverTime: now() });
      return;
    }
    if (type === "leave") {
      if (room && detach(room, socket)) {
        await persist(room);
        await broadcastParticipants(room);
      }
      return;
    }
    if (!room || !room.sockets.has(socket)) {
      error(socket, "not_joined", "Join a room before sending this message");
      return;
    }
    if (type === "patchState") {
      const patch = message.patch;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        error(socket, "invalid_state", "The state patch is invalid");
        return;
      }
      const typedPatch = patch as Record<string, unknown>;
      if (
        !(await permitted(principal, room.id, {
          type: "patchState",
          patch: typedPatch,
        }))
      ) {
        error(socket, "forbidden", "This device cannot update the state");
        return;
      }
      let state: unknown = {
        ...(room.state &&
        typeof room.state === "object" &&
        !Array.isArray(room.state)
          ? (room.state as Record<string, unknown>)
          : {}),
        ...typedPatch,
      };
      if (options.normalizeState)
        state = await options.normalizeState(state, room.plan, room.state);
      if (
        options.validateState &&
        !(await options.validateState(state, room.plan))
      ) {
        error(socket, "invalid_state", "The state is invalid");
        return;
      }
      if (
        !(await permitted(principal, room.id, {
          type: "patchState",
          patch: typedPatch,
        }))
      ) {
        error(socket, "access_revoked", "Access to this session was revoked");
        return;
      }
      const previousState = room.state;
      const previousLastActivity = room.lastActivity;
      room.state = state;
      try {
        await persist(room);
      } catch (cause) {
        room.state = previousState;
        room.lastActivity = previousLastActivity;
        throw cause;
      }
      const stateSnap = roomSnapshot(room);
      broadcastToRoom(room, "state", {
        state,
        ...signedParts(stateSnap, "state"),
      });
      options.onRoomChanged?.(stateSnap);
    } else if (type === "setPlan") {
      if (!(await permitted(principal, room.id, "setPlan"))) {
        error(socket, "forbidden", "This device cannot update the plan");
        return;
      }
      if (
        typeof message.baseVersion !== "number" ||
        !Number.isFinite(message.baseVersion) ||
        message.baseVersion !== room.planVersion
      ) {
        send(socket, "plan_conflict", {
          room: room.id,
          plan: room.plan,
          planVersion: room.planVersion,
        });
        return;
      }
      const plan = message.entries ?? message.plan;
      if (!Array.isArray(plan)) {
        error(socket, "invalid_plan", "The plan is invalid");
        return;
      }
      let accessRevoked = false;
      const updated = await planMutation(
        room,
        plan,
        async () => {
          const allowed = await permitted(principal, room.id, "setPlan");
          accessRevoked = !allowed;
          return allowed;
        },
        principal,
      );
      if (!updated) {
        if (accessRevoked) {
          error(socket, "access_revoked", "Access to this session was revoked");
          return;
        }
        error(socket, "invalid_plan", "The plan is invalid");
        return;
      }
    } else if (type === "ready") {
      const participant = room.sockets.get(socket)!.participant;
      participant.ready = message.planVersion === room.planVersion;
      await persistActivity(room);
      await broadcastParticipants(room);
    } else if (type === "end") {
      if (!(await permitted(principal, room.id, "end"))) {
        error(socket, "forbidden", "This device cannot end the room");
        return;
      }
      endingRooms.add(room.id);
      await pendingPersistence.get(room.id)?.catch(() => undefined);
      endedRooms.set(room.id, now());
      try {
        await saveEndedRooms();
        await removeSessionSnapshot(join(sessionsDir, `${room.id}.json`));
      } catch (cause) {
        endingRooms.delete(room.id);
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") {
          endedRooms.delete(room.id);
          await saveEndedRooms().catch(() => undefined);
          error(socket, "snapshot_delete_failed", "Could not delete room data");
          return;
        }
      }
      if (rooms.get(room.id) === room) {
        broadcastToRoom(room, "ended");
        rooms.delete(room.id);
        room.sockets.clear();
        room.participants.clear();
        lastActivityPersistence.delete(room.id);
      }
      await options.onEnd?.(principal, room.id);
      options.onRoomEnded?.(room.id);
      endingRooms.delete(room.id);
    } else {
      error(socket, "unknown_message", `Unknown message type: ${type}`);
    }
  }

  async function pruneExpired(): Promise<void> {
    for (const room of [...rooms.values()])
      if (now() - room.lastActivity >= expirationMs) await activeRoom(room.id);
  }

  const expirationTimer = setInterval(() => {
    void pruneExpired().catch((error: unknown) => {
      console.error("Could not prune expired live rooms", error);
    });
  }, 60_000);
  expirationTimer.unref();
  const heartbeatTimer = setInterval(() => {
    for (const socket of wss.clients) {
      const heartbeatSocket = socket as WebSocket & { isAlive?: boolean };
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (heartbeatSocket.isAlive === false) {
        socket.terminate();
        continue;
      }
      heartbeatSocket.isAlive = false;
      socket.ping();
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref();

  wss.on("connection", (socket: WebSocket, request: IncomingMessage) => {
    const principal = (
      request as IncomingMessage & { musicocielPrincipal?: unknown }
    ).musicocielPrincipal;
    const heartbeatSocket = socket as WebSocket & { isAlive?: boolean };
    heartbeatSocket.isAlive = true;
    socket.on("pong", () => {
      heartbeatSocket.isAlive = true;
    });
    socket.on("error", () => socket.terminate());
    socket.on("message", (data) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      const depth = messageQueueDepths.get(socket) ?? 0;
      if (depth >= 64) {
        socket.close(1008, "Too many pending messages");
        return;
      }
      messageQueueDepths.set(socket, depth + 1);
      let roomId: string | undefined;
      try {
        const message = JSON.parse(
          Buffer.from(data as Buffer).toString("utf8"),
        ) as {
          type?: unknown;
          room?: unknown;
        };
        if (
          typeof message.room === "string" &&
          (message.type === "join" || rooms.has(message.room))
        )
          roomId = message.room;
      } catch {
        roomId = undefined;
      }
      if (!roomId)
        roomId = [...rooms.values()].find((room) =>
          room.sockets.has(socket),
        )?.id;
      const previousSocket = messageQueues.get(socket) ?? Promise.resolve();
      const previousRoom = roomId
        ? (roomMessageQueues.get(roomId) ?? Promise.resolve())
        : Promise.resolve();
      const queuedMessage: { promise?: Promise<void> } = {};
      const current = Promise.all([previousSocket, previousRoom])
        .then(() => {
          if (socket.readyState === WebSocket.OPEN)
            return onMessage(socket, principal, Buffer.from(data as Buffer));
        })
        .catch(() => error(socket, "internal_error", "Internal server error"))
        .finally(() => {
          if (roomId && roomMessageQueues.get(roomId) === queuedMessage.promise)
            roomMessageQueues.delete(roomId);
          const remaining = (messageQueueDepths.get(socket) ?? 1) - 1;
          if (remaining > 0) messageQueueDepths.set(socket, remaining);
          else messageQueueDepths.delete(socket);
        });
      queuedMessage.promise = current;
      messageQueues.set(socket, current);
      if (roomId) roomMessageQueues.set(roomId, current);
    });
    socket.on("close", () => {
      for (const room of rooms.values()) {
        if (detach(room, socket)) void broadcastParticipants(room);
      }
    });
  });

  return {
    ready,
    async handleUpgrade(request, socket, head) {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (url.pathname !== "/ws") return false;
      await ready;
      const principal = await options.principalOf?.(request);
      Object.assign(request, { musicocielPrincipal: principal });
      wss.handleUpgrade(request, socket, head, (ws) =>
        wss.emit("connection", ws, request),
      );
      return true;
    },
    async refreshAccess(roomId, deviceId) {
      await ready;
      for (const room of rooms.values()) {
        if (roomId && room.id !== roomId) continue;
        for (const [socket, record] of room.sockets) {
          if (deviceId && record.participant.id !== deviceId) continue;
          if (!(await permitted(record.principal, room.id, "join"))) {
            error(
              socket,
              "access_revoked",
              "Access to this session was revoked",
            );
            detach(room, socket);
            socket.close(4003, "access_revoked");
            continue;
          }
          send(socket, "accessChanged");
        }
        await broadcastParticipants(room);
      }
    },
    async renameParticipant(deviceId, name) {
      for (const room of rooms.values()) {
        const participant = room.participants.get(deviceId);
        if (!participant) continue;
        participant.name = name;
        await broadcastParticipants(room);
      }
    },
    async notifyRoom(roomId, type, predicate = () => true) {
      const room = await activeRoom(roomId);
      if (!room || endingRooms.has(room.id)) return;
      for (const [socket, record] of room.sockets)
        if (await predicate(record.principal)) send(socket, type, {});
    },
    listRooms(filter = () => true) {
      return [...rooms.values()]
        .filter((room) => filter(room.id))
        .map((room) => {
          const state =
            room.state && typeof room.state === "object"
              ? (room.state as Record<string, unknown>)
              : undefined;
          return {
            id: room.id,
            ...(room.title ? { title: room.title } : {}),
            created: room.created,
            lastActivity: room.lastActivity,
            participants: room.participants.size,
            plan: room.plan,
            ...(typeof state?.entry === "string"
              ? { currentEntry: state.entry }
              : {}),
          };
        });
    },
    listParticipants(roomId) {
      const room = rooms.get(roomId);
      return room
        ? [...room.participants.values()].map((participant) => ({
            ...participant,
          }))
        : [];
    },
    async updatePlan(roomId, update) {
      await ready;
      const room = await activeRoom(roomId);
      if (!room || endingRooms.has(room.id)) return false;
      const previous = roomMessageQueues.get(roomId) ?? Promise.resolve();
      const operation = previous
        .catch(() => undefined)
        .then(async () => {
          if (rooms.get(roomId) !== room || endingRooms.has(room.id))
            return false;
          const plan = update(room.plan);
          if (plan === undefined) return true;
          return planMutation(room, plan);
        });
      const pending = operation.then(
        () => undefined,
        () => undefined,
      );
      roomMessageQueues.set(roomId, pending);
      try {
        return await operation;
      } finally {
        if (roomMessageQueues.get(roomId) === pending)
          roomMessageQueues.delete(roomId);
      }
    },
    getRoomSnapshot(roomId) {
      const room = rooms.get(roomId);
      return room ? roomSnapshot(room) : undefined;
    },
    listRoomSnapshots() {
      return [...rooms.values()].map(roomSnapshot);
    },
    applyRemoteSnapshot,
    listEndedRooms() {
      pruneEndedRooms();
      return Object.fromEntries(endedRooms);
    },
    applyRemoteEnd,
    async close() {
      const attempt =
        closePromise ??
        (closePromise = (async () => {
          clearInterval(expirationTimer);
          clearInterval(heartbeatTimer);
          for (const client of wss.clients) client.terminate();
          await new Promise<void>((resolveClose) =>
            wss.close(() => resolveClose()),
          );
          for (const room of rooms.values())
            await persist(room, { touchActivity: false });
          await endedRoomsWrite;
        })());
      try {
        await attempt;
      } catch (cause) {
        if (closePromise === attempt) closePromise = undefined;
        throw cause;
      }
    },
  };
}
