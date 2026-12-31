import { createServer, type IncomingMessage } from "node:http";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiveServer, type LiveServerOptions } from "../src/server.js";
import {
  LiveClient,
  type SocketConstructor,
  type SocketMessage,
} from "../src/client.js";

const directories: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];
const liveInstances: Array<Awaited<ReturnType<typeof createLiveServer>>> = [];
const sockets: WebSocket[] = [];
const clients: LiveClient[] = [];

function principalFromRequest(request: IncomingMessage): string {
  const header = request.headers["sec-websocket-protocol"];
  const protocols = (Array.isArray(header) ? header : header ? [header] : [])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim());
  return (
    protocols
      .find((value) => value.startsWith("musicociel.bearer."))
      ?.slice("musicociel.bearer.".length) ?? "anonymous"
  );
}

async function setup(
  dataDir: string,
  options: Partial<LiveServerOptions> = {},
) {
  const live = await createLiveServer({
    dataDir,
    canCreate: () => true,
    authorize: () => true,
    participantOf: (principal) => ({
      id: String(principal),
      name: String(principal),
    }),
    principalOf: principalFromRequest,
    validatePlan: (plan) => Array.isArray(plan),
    validateState: (state) => Boolean(state && typeof state === "object"),
    ...options,
  });
  liveInstances.push(live);
  const server = createServer();
  servers.push(server);
  server.on("upgrade", (request, socket, head) => {
    void live.handleUpgrade(request, socket, head);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected TCP listener");
  return { live, url: `ws://127.0.0.1:${address.port}/ws` };
}

function connect(url: string, device = "device-a"): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, [
      "musicociel",
      `musicociel.bearer.${device}`,
    ]);
    sockets.push(socket);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function connectAnonymous(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, ["musicociel"]);
    sockets.push(socket);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function nextMessage(
  socket: WebSocket,
  type: string,
  predicate: (message: Record<string, unknown>) => boolean = () => true,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", listener);
      reject(new Error(`Timed out waiting for ${type}`));
    }, 4000);
    const listener = (data: WebSocket.RawData) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      if (message.type !== type || !predicate(message)) return;
      clearTimeout(timer);
      socket.off("message", listener);
      resolve(message);
    };
    socket.on("message", listener);
  });
}

function nextClientMessage(
  client: LiveClient,
  type: string,
  predicate: (message: SocketMessage) => boolean = () => true,
): Promise<SocketMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${type}`));
    }, 5000);
    const unsubscribe = client.subscribe((message) => {
      if (message.type !== type || !predicate(message)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(message);
    });
  });
}

async function createRoom(
  socket: WebSocket,
  plan: unknown[] = [],
  title = "Test session",
) {
  const created = nextMessage(socket, "created");
  const joined = nextMessage(socket, "joined");
  socket.send(JSON.stringify({ type: "create", plan, title }));
  const roomId = String((await created).room);
  await joined;
  return roomId;
}

function waitForConnected(
  client: LiveClient,
  expected: boolean,
): Promise<void> {
  if (client.connected.get() === expected) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = client.connected.subscribe((value) => {
      if (value === expected) {
        unsubscribe();
        resolve();
      }
    });
  });
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const socket of sockets.splice(0))
    if (
      socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING
    )
      socket.terminate();
  await Promise.all(liveInstances.splice(0).map((live) => live.close()));
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("live rooms", () => {
  it("uses a five-second reconnect cap and supports immediate retries", async () => {
    vi.useFakeTimers();
    class RetrySocket {
      readyState = 0;
      private listeners = new Map<string, (event: any) => void>();

      constructor(_url: string, _protocols?: string | string[]) {
        instances.push(this);
      }

      send() {}

      close() {
        this.readyState = 3;
        this.listeners.get("close")?.({});
      }

      addEventListener(type: string, listener: (event: any) => void) {
        this.listeners.set(type, listener);
      }
    }
    const instances: RetrySocket[] = [];
    const client = new LiveClient({
      url: "ws://example.test/ws",
      WebSocket: RetrySocket as unknown as SocketConstructor,
    });
    clients.push(client);

    try {
      for (const delay of [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000]) {
        const previousCount = instances.length;
        instances.at(-1)!.close();
        await vi.advanceTimersByTimeAsync(delay);
        expect(instances).toHaveLength(previousCount + 1);
      }

      const previousCount = instances.length;
      instances.at(-1)!.close();
      client.retryNow();
      expect(instances).toHaveLength(previousCount + 1);

      const retriedCount = instances.length;
      instances.at(-1)!.close();
      await vi.advanceTimersByTimeAsync(249);
      expect(instances).toHaveLength(retriedCount);
      await vi.advanceTimersByTimeAsync(1);
      expect(instances).toHaveLength(retriedCount + 1);
    } finally {
      client.close();
      vi.useRealTimers();
    }
  });

  it("skips unreadable room files without deleting them", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-unreadable-"),
    );
    directories.push(dataDir);
    const sessionsDir = join(dataDir, "sessions");
    await mkdir(join(sessionsDir, "unreadable.json"), { recursive: true });

    const { live } = await setup(dataDir);
    await live.ready;

    expect(await readdir(sessionsDir)).toContain("unreadable.json");
  });

  it("authorizes each mutation and requires both rights for a combined patch", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-live-rights-"));
    directories.push(dataDir);
    const rights: Record<string, Set<string>> = {
      owner: new Set(["setSong", "setSlide", "editPlan"]),
      song: new Set(["setSong"]),
      slide: new Set(["setSlide"]),
      follower: new Set(),
    };
    const { url } = await setup(dataDir, {
      authorize: (principal, _room, action) => {
        const held = rights[String(principal)] ?? new Set<string>();
        if (action === "join" || action === "listParticipants") return true;
        if (action === "setPlan") return held.has("editPlan");
        if (action === "end") return held.has("admin");
        if (action.type === "patchState") {
          const needed = [
            ...(Object.hasOwn(action.patch, "entry") ? ["setSong"] : []),
            ...(Object.hasOwn(action.patch, "slide") ? ["setSlide"] : []),
          ];
          return needed.length > 0 && needed.every((right) => held.has(right));
        }
        return false;
      },
    });
    const owner = await connect(url, "owner");
    const room = await createRoom(owner);
    const song = await connect(url, "song");
    const songJoined = nextMessage(song, "joined");
    song.send(JSON.stringify({ type: "join", room }));
    await songJoined;
    const state = nextMessage(owner, "state");
    song.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "one" },
      }),
    );
    expect((await state).state).toEqual({ entry: "one" });

    const denied = nextMessage(song, "error");
    song.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "two", slide: { entry: "two", section: 1 } },
      }),
    );
    expect((await denied).code).toBe("forbidden");

    const slide = await connect(url, "slide");
    const slideJoined = nextMessage(slide, "joined");
    slide.send(JSON.stringify({ type: "join", room }));
    await slideJoined;
    const combinedState = nextMessage(
      owner,
      "state",
      (message) => (message.state as { entry?: string })?.entry === "two",
    );
    owner.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "two", slide: { entry: "two", section: 1 } },
      }),
    );
    expect((await combinedState).state).toEqual({
      entry: "two",
      slide: { entry: "two", section: 1 },
    });
  });

  it("serializes patches from two leaders without losing different keys", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-concurrent-patches-"),
    );
    directories.push(dataDir);
    const { url } = await setup(dataDir);
    const firstLeader = await connect(url, "leader-a");
    const room = await createRoom(firstLeader);
    const secondLeader = await connect(url, "leader-b");
    const joined = nextMessage(secondLeader, "joined");
    secondLeader.send(JSON.stringify({ type: "join", room }));
    await joined;

    const completeState = nextMessage(firstLeader, "state", (message) => {
      const state = message.state as { first?: string; second?: string };
      return state.first === "A" && state.second === "B";
    });
    firstLeader.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { first: "A" },
      }),
    );
    secondLeader.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { second: "B" },
      }),
    );
    expect((await completeState).state).toEqual({ first: "A", second: "B" });
  });

  it("closes sockets when refreshAccess finds the join right revoked", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-live-refresh-"));
    directories.push(dataDir);
    let followerAllowed = true;
    const { live, url } = await setup(dataDir, {
      authorize: (principal, _room, action) =>
        action !== "join" || principal !== "follower" || followerAllowed,
    });
    const owner = await connect(url, "owner");
    const room = await createRoom(owner);
    const follower = await connect(url, "follower");
    const joined = nextMessage(follower, "joined");
    follower.send(JSON.stringify({ type: "join", room }));
    await joined;
    followerAllowed = false;
    const closed = new Promise<number>((resolve) =>
      follower.once("close", (code) => resolve(code)),
    );
    await live.refreshAccess(room, "follower");
    expect(await closed).toBe(4003);
  });

  it("notifies still-authorized devices when their access refreshes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-live-access-"));
    directories.push(dataDir);
    const { live, url } = await setup(dataDir);
    const owner = await connect(url, "owner");
    const room = await createRoom(owner);
    const follower = await connect(url, "follower");
    const joined = nextMessage(follower, "joined");
    follower.send(JSON.stringify({ type: "join", room }));
    await joined;

    const accessChanged = nextMessage(follower, "accessChanged");
    await live.refreshAccess(room, "follower");
    expect(await accessChanged).toMatchObject({ type: "accessChanged" });
  });

  it.each([3, 4])(
    "rechecks join authorization after asynchronous room work at check %i",
    async (revokeAt) => {
      const dataDir = await mkdtemp(
        join(tmpdir(), "musicociel-live-join-race-"),
      );
      directories.push(dataDir);
      let joinChecks = 0;
      const { live, url } = await setup(dataDir, {
        authorize: (_principal, _room, action) =>
          action !== "join" || ++joinChecks !== revokeAt,
      });
      const owner = await connect(url, "owner");
      const room = await createRoom(owner);
      const joiner = await connect(url, "joiner");
      const joinerMessages: string[] = [];
      joiner.on("message", (data) => {
        joinerMessages.push(
          (JSON.parse(data.toString()) as { type: string }).type,
        );
      });
      const revoked = nextMessage(joiner, "error");
      joiner.send(JSON.stringify({ type: "join", room }));

      expect(await revoked).toMatchObject({ code: "access_revoked" });
      expect(joinerMessages).not.toContain("joined");
      expect(live.listRooms()).toMatchObject([{ id: room, participants: 1 }]);
    },
  );

  it("removes a room when its initial snapshot cannot be persisted", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-create-persist-fail-"),
    );
    directories.push(dataDir);
    const onEnd = vi.fn();
    const { live, url } = await setup(dataDir, {
      writeSessionSnapshot: async () => {
        throw new Error("disk failure");
      },
      onEnd,
    });
    const owner = await connect(url, "owner");
    const failed = nextMessage(owner, "error");

    owner.send(JSON.stringify({ type: "create", plan: [] }));

    expect(await failed).toMatchObject({
      type: "error",
      code: "internal_error",
    });
    expect(live.listRooms()).toEqual([]);
    expect(onEnd).toHaveBeenCalledWith(undefined, expect.any(String));
  });

  it("rechecks room creation rights after plan validation", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-create-revoked-"),
    );
    directories.push(dataDir);
    let releaseValidation!: () => void;
    let announceValidation!: () => void;
    const validationEntered = new Promise<void>((resolve) => {
      announceValidation = resolve;
    });
    const validationGate = new Promise<void>((resolve) => {
      releaseValidation = resolve;
    });
    let createChecks = 0;
    const onCreate = vi.fn();
    const { live, url } = await setup(dataDir, {
      canCreate: () => ++createChecks === 1,
      validatePlan: async () => {
        announceValidation();
        await validationGate;
        return true;
      },
      onCreate,
    });
    const owner = await connect(url, "owner");
    const denied = nextMessage(owner, "error");

    owner.send(JSON.stringify({ type: "create", plan: [] }));
    await validationEntered;
    releaseValidation();

    expect(await denied).toMatchObject({
      type: "error",
      code: "forbidden",
    });
    expect(createChecks).toBe(2);
    expect(onCreate).not.toHaveBeenCalled();
    expect(live.listRooms()).toEqual([]);
  });

  it("assigns distinct participants to anonymous sockets", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-anonymous-participants-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir, { participantOf: undefined });
    const first = await connectAnonymous(url);
    const room = await createRoom(first);
    const second = await connectAnonymous(url);
    const joined = nextMessage(second, "joined");

    second.send(JSON.stringify({ type: "join", room }));

    const message = await joined;
    const participants = message.participants as Array<{
      id: string;
      name: string;
    }>;
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
    expect(room).toMatch(uuid);
    for (const { id } of participants)
      expect(id.replace(/^guest-/u, "")).toMatch(uuid);
    expect(participants).toHaveLength(2);
    expect(new Set(participants.map(({ id }) => id)).size).toBe(2);
    expect(participants.map(({ name }) => name)).toEqual(["Guest", "Guest"]);
    expect(live.listRooms()).toMatchObject([{ id: room, participants: 2 }]);
  });

  it.each(["patchState", "setPlan"] as const)(
    "rechecks %s authorization after asynchronous validation",
    async (type) => {
      const dataDir = await mkdtemp(
        join(tmpdir(), "musicociel-live-write-revoke-"),
      );
      directories.push(dataDir);
      let allowed = true;
      let gateValidation = false;
      let releaseValidation!: () => void;
      let announceValidation!: () => void;
      const validationEntered = new Promise<void>((resolve) => {
        announceValidation = resolve;
      });
      const validationGate = new Promise<void>((resolve) => {
        releaseValidation = resolve;
      });
      const { live, url } = await setup(dataDir, {
        authorize: (_principal, _room, action) => {
          if (
            action === "setPlan" ||
            (typeof action === "object" && action.type === "patchState")
          )
            return allowed;
          return true;
        },
        validatePlan: async (plan) => {
          if (gateValidation && type === "setPlan") {
            announceValidation();
            await validationGate;
          }
          return Array.isArray(plan);
        },
        validateState: async (state) => {
          if (gateValidation && type === "patchState") {
            announceValidation();
            await validationGate;
          }
          return Boolean(state && typeof state === "object");
        },
      });
      const owner = await connect(url, "owner");
      const room = await createRoom(owner, [{ id: "initial" }]);
      gateValidation = true;
      const revoked = nextMessage(
        owner,
        "error",
        (message) => message.code === "access_revoked",
      );
      if (type === "patchState") {
        owner.send(
          JSON.stringify({
            type,
            room,
            patch: { entry: "initial" },
          }),
        );
      } else {
        owner.send(
          JSON.stringify({
            type,
            room,
            baseVersion: 1,
            entries: [{ id: "replacement" }],
          }),
        );
      }
      await validationEntered;
      allowed = false;
      releaseValidation();

      expect(await revoked).toMatchObject({
        type: "error",
        code: "access_revoked",
      });
      expect(live.listRooms()).toMatchObject([
        { id: room, plan: [{ id: "initial" }] },
      ]);
      expect(live.listRooms()[0]?.currentEntry).toBeUndefined();
    },
  );

  it("deduplicates participants by device and filters, renames, and lists them", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-participants-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir, {
      authorize: (principal, _room, action) =>
        action !== "listParticipants" || principal === "device-a",
    });
    const first = await connect(url, "device-a");
    const room = await createRoom(first, [{ id: "song-1" }], "Evening set");
    const second = await connect(url, "device-a");
    const firstUpdate = nextMessage(
      first,
      "participants",
      (message) =>
        Array.isArray(message.participants) &&
        (message.participants[0] as { connections?: number }).connections === 2,
    );
    const secondJoined = nextMessage(second, "joined");
    second.send(JSON.stringify({ type: "join", room }));
    expect(await secondJoined).toHaveProperty("participants");
    expect((await firstUpdate).participants).toMatchObject([
      { id: "device-a", name: "device-a", online: true, connections: 2 },
    ]);

    const hidden = await connect(url, "device-b");
    const hiddenMessages: Record<string, unknown>[] = [];
    hidden.on("message", (data) =>
      hiddenMessages.push(
        JSON.parse(data.toString()) as Record<string, unknown>,
      ),
    );
    const hiddenJoined = nextMessage(hidden, "joined");
    hidden.send(JSON.stringify({ type: "join", room }));
    expect(await hiddenJoined).not.toHaveProperty("participants");
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(
      hiddenMessages.some((message) => message.type === "participants"),
    ).toBe(false);

    const renamed = nextMessage(
      first,
      "participants",
      (message) =>
        Array.isArray(message.participants) &&
        (message.participants[0] as { name?: string }).name === "New pseudo",
    );
    await live.renameParticipant("device-a", "New pseudo");
    expect((await renamed).participants).toMatchObject([
      { id: "device-a", name: "New pseudo", connections: 2 },
      { id: "device-b", name: "device-b", connections: 1 },
    ]);
    expect(live.listRooms()).toMatchObject([
      { id: room, title: "Evening set", participants: 2 },
    ]);
    expect(live.listRooms((id) => id === "missing")).toEqual([]);
  });

  it("notifies every authorized sharer when room access links change", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-link-notifications-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir);
    const owner = await connect(url, "owner");
    const room = await createRoom(owner, [{ id: "song-1" }]);
    const coLeader = await connect(url, "co-leader");
    const coLeaderJoined = nextMessage(coLeader, "joined");
    coLeader.send(JSON.stringify({ type: "join", room }));
    await coLeaderJoined;
    const follower = await connect(url, "follower");
    const followerMessages: Record<string, unknown>[] = [];
    follower.on("message", (data) =>
      followerMessages.push(
        JSON.parse(data.toString()) as Record<string, unknown>,
      ),
    );
    const followerJoined = nextMessage(follower, "joined");
    follower.send(JSON.stringify({ type: "join", room }));
    await followerJoined;

    const ownerUpdate = nextMessage(owner, "linksChanged");
    const coLeaderUpdate = nextMessage(coLeader, "linksChanged");
    await live.notifyRoom(
      room,
      "linksChanged",
      (principal) => principal === "owner" || principal === "co-leader",
    );
    await Promise.all([ownerUpdate, coLeaderUpdate]);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(
      followerMessages.some((message) => message.type === "linksChanged"),
    ).toBe(false);
  });

  it("updates plans, broadcasts them, normalizes stale state, and discards old snapshots", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-live-plan-"));
    directories.push(dataDir);
    const sessionsDir = join(dataDir, "sessions");
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(sessionsDir, { recursive: true }),
    );
    const oldPath = join(sessionsDir, "old.json");
    await writeFile(
      oldPath,
      JSON.stringify({
        id: "old",
        plan: [],
        planVersion: 1,
        state: null,
        lastActivity: Date.now(),
      }),
    );
    const { live, url } = await setup(dataDir, {
      normalizeState: (state, plan) => {
        if (!state || typeof state !== "object") return state;
        const value = state as { entry?: string; slide?: { entry: string } };
        if (
          value.slide &&
          value.slide.entry !== value.entry &&
          (!Array.isArray(plan) ||
            !(plan as Array<{ id: string }>).some(
              (entry) => entry.id === value.slide?.entry,
            ))
        ) {
          const remaining = { ...value };
          delete remaining.slide;
          return remaining;
        }
        return state;
      },
    });
    expect(live.listRooms()).toEqual([]);
    const owner = await connect(url, "owner");
    const room = await createRoom(owner, [{ id: "one" }, { id: "two" }]);
    const stateUpdate = nextMessage(owner, "state");
    owner.send(
      JSON.stringify({
        type: "patchState",
        room,
        patch: { entry: "two", slide: { entry: "one", section: 3 } },
      }),
    );
    await stateUpdate;
    expect(live.listRooms()).toMatchObject([{ id: room, currentEntry: "two" }]);

    const plan = nextMessage(owner, "plan");
    const state = nextMessage(
      owner,
      "state",
      (message) =>
        JSON.stringify(message.state) === JSON.stringify({ entry: "two" }),
    );
    expect(
      await live.updatePlan(room, (currentPlan) =>
        Array.isArray(currentPlan) ? [{ id: "two" }] : undefined,
      ),
    ).toBe(true);
    expect((await plan).plan).toEqual([{ id: "two" }]);
    expect((await state).state).toEqual({ entry: "two" });
    expect(await live.updatePlan("missing", () => [])).toBe(false);
  });

  it("runs plan refresh updaters after queued leader plan changes", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-plan-refresh-race-"),
    );
    directories.push(dataDir);
    let releaseLeaderPlan!: () => void;
    let announceLeaderPlan!: () => void;
    const leaderPlanEntered = new Promise<void>((resolve) => {
      announceLeaderPlan = resolve;
    });
    const leaderPlanGate = new Promise<void>((resolve) => {
      releaseLeaderPlan = resolve;
    });
    const { live, url } = await setup(dataDir, {
      authorize: async (_principal, _room, action) => {
        if (action === "setPlan") {
          announceLeaderPlan();
          await leaderPlanGate;
        }
        return true;
      },
    });
    const owner = await connect(url, "owner");
    const room = await createRoom(owner, [{ id: "song", commit: "old" }]);
    try {
      const leaderPlan = nextMessage(owner, "plan");
      owner.send(
        JSON.stringify({
          type: "setPlan",
          room,
          baseVersion: 1,
          entries: [{ id: "song", commit: "leader" }],
        }),
      );
      await leaderPlanEntered;

      let updaterInput: unknown;
      const refresh = live.updatePlan(room, (currentPlan) => {
        updaterInput = currentPlan;
        if (!Array.isArray(currentPlan)) return undefined;
        let changed = false;
        const plan = currentPlan.map((entry) => {
          const item = entry as { id?: string; commit?: string };
          if (item.id !== "song" || item.commit !== "old") return entry;
          changed = true;
          return { ...item, commit: "refresh" };
        });
        return changed ? plan : undefined;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      releaseLeaderPlan();

      expect((await leaderPlan).plan).toEqual([
        { id: "song", commit: "leader" },
      ]);
      expect(await refresh).toBe(true);
      expect(updaterInput).toEqual([{ id: "song", commit: "leader" }]);
      expect(live.listRooms()).toMatchObject([
        { id: room, plan: [{ id: "song", commit: "leader" }] },
      ]);
    } finally {
      releaseLeaderPlan();
    }
  });

  it("rejects non-array plans and restores the current plan", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-invalid-plan-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir, { validatePlan: undefined });
    const owner = await connect(url, "owner");

    const invalidCreate = nextMessage(
      owner,
      "error",
      (message) => message.code === "invalid_plan",
    );
    owner.send(JSON.stringify({ type: "create", plan: { id: "invalid" } }));
    expect((await invalidCreate).code).toBe("invalid_plan");
    expect(live.listRooms()).toEqual([]);

    const plan = [{ id: "song", commit: "head" }];
    const room = await createRoom(owner, plan);
    expect(await live.updatePlan(room, () => ({ id: "invalid" }))).toBe(false);

    const invalidSetPlan = nextMessage(
      owner,
      "error",
      (message) => message.code === "invalid_plan",
    );
    owner.send(JSON.stringify({ type: "setPlan", room, baseVersion: 1 }));
    expect(await invalidSetPlan).toMatchObject({
      type: "error",
      code: "invalid_plan",
    });
    expect(live.listRooms()).toMatchObject([{ id: room, plan }]);

    await live.close();
    const restored = await createLiveServer({ dataDir });
    liveInstances.push(restored);
    await restored.ready;
    expect(restored.listRooms()).toMatchObject([{ id: room, plan }]);
  });

  it("rejects a queued offline plan after another client changes the plan", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-plan-conflict-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir);
    const offlineLeader = await connect(url, "offline-leader");
    const created = nextMessage(offlineLeader, "created");
    const initialJoin = nextMessage(offlineLeader, "joined");
    offlineLeader.send(
      JSON.stringify({ type: "create", plan: [{ id: "old" }] }),
    );
    const room = String((await created).room);
    const initial = await initialJoin;
    const baseVersion = Number(initial.planVersion);

    const coLeader = await connect(url, "co-leader");
    const coLeaderJoined = nextMessage(coLeader, "joined");
    coLeader.send(JSON.stringify({ type: "join", room }));
    const coLeaderState = await coLeaderJoined;
    offlineLeader.terminate();

    const leaderPlan = nextMessage(coLeader, "plan");
    coLeader.send(
      JSON.stringify({
        type: "setPlan",
        room,
        baseVersion: coLeaderState.planVersion,
        entries: [{ id: "co-leader" }],
      }),
    );
    await leaderPlan;

    const reconnectedLeader = await connect(url, "offline-leader");
    const rejoined = nextMessage(reconnectedLeader, "joined");
    reconnectedLeader.send(JSON.stringify({ type: "join", room }));
    expect(await rejoined).toMatchObject({
      plan: [{ id: "co-leader" }],
      planVersion: baseVersion + 1,
    });
    const conflict = nextMessage(reconnectedLeader, "plan_conflict");
    reconnectedLeader.send(
      JSON.stringify({
        type: "setPlan",
        room,
        baseVersion,
        entries: [{ id: "offline-leader" }],
      }),
    );
    expect(await conflict).toMatchObject({
      room,
      plan: [{ id: "co-leader" }],
      planVersion: baseVersion + 1,
    });
    expect(live.listRooms()).toMatchObject([
      { id: room, plan: [{ id: "co-leader" }] },
    ]);
  });

  it("calls the end hook when a room expires from inactivity", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-expired-room-"),
    );
    directories.push(dataDir);
    let now = 1_800_000_000_000;
    const ended: Array<{ principal: unknown; room: string }> = [];
    const { live, url } = await setup(dataDir, {
      now: () => now,
      onEnd: async (principal, room) => {
        ended.push({ principal, room });
      },
    });
    const owner = await connect(url, "owner");
    const room = await createRoom(owner, []);
    now += 12 * 60 * 60 * 1000 + 1;

    const requester = await connect(url, "requester");
    const notFound = nextMessage(requester, "error");
    requester.send(JSON.stringify({ type: "join", room }));
    expect((await notFound).code).toBe("not_found");
    expect(ended).toEqual([{ principal: undefined, room }]);
    expect(live.listRooms()).toEqual([]);
  });

  it("ends expired persisted rooms during startup", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-expired-persisted-room-"),
    );
    directories.push(dataDir);
    let now = 1_800_000_000_000;
    const initial = await setup(dataDir, { now: () => now });
    const owner = await connect(initial.url, "owner");
    const room = await createRoom(owner, []);
    await initial.live.close();
    now += 12 * 60 * 60 * 1000 + 1;

    const onEnd = vi.fn(async (_principal: unknown, _room: string) => {
      throw new Error("end hook failed");
    });
    const { live } = await setup(dataDir, { now: () => now, onEnd });
    await live.ready;

    expect(onEnd).toHaveBeenCalledWith(undefined, room);
    expect(await readdir(join(dataDir, "sessions"))).not.toContain(
      `${room}.json`,
    );
    expect(live.listRooms()).toEqual([]);
  });

  it("logs an end-hook failure from the expiration timer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const dataDir = await mkdtemp(
        join(tmpdir(), "musicociel-live-expiration-error-"),
      );
      directories.push(dataDir);
      let now = 1_800_000_000_000;
      const { live, url } = await setup(dataDir, {
        now: () => now,
        heartbeatIntervalMs: 1_000_000,
        onEnd: async () => {
          throw new Error("end hook failed");
        },
      });
      const owner = await connect(url, "owner");
      await createRoom(owner, []);
      now += 12 * 60 * 60 * 1000 + 1;

      await vi.advanceTimersByTimeAsync(60_000);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      await vi.waitFor(
        () =>
          expect(logged).toHaveBeenCalledWith(
            "Could not prune expired live rooms",
            expect.objectContaining({ message: "end hook failed" }),
          ),
        { timeout: 1_000 },
      );
      expect(live.listRooms()).toEqual([]);
    } finally {
      logged.mockRestore();
      vi.useRealTimers();
    }
  });

  it("replays offline patches in order so the latest same-field value wins", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-client-queue-"),
    );
    directories.push(dataDir);
    const { url } = await setup(dataDir);
    const instances: WebSocket[] = [];
    class TrackingSocket extends WebSocket {
      constructor(address: string, protocols?: string | string[]) {
        super(address, protocols);
        instances.push(this);
      }
    }
    const client = new LiveClient({
      url,
      WebSocket: TrackingSocket as unknown as SocketConstructor,
      token: () => "device-a",
    });
    clients.push(client);
    await waitForConnected(client, true);
    const created = nextClientMessage(client, "created");
    const joined = nextClientMessage(client, "joined");
    client.send({ type: "create", plan: [] });
    const room = String((await created).room);
    await joined;
    const initialState = nextClientMessage(client, "state");
    client.send({ type: "patchState", room, patch: { entry: "initial" } });
    await initialState;

    const offline = waitForConnected(client, false);
    instances[0]!.terminate();
    await offline;
    const offlinePlan = nextClientMessage(client, "plan");
    client.send({
      type: "setPlan",
      room,
      entries: [{ id: "offline-plan" }],
    });
    client.send({ type: "patchState", room, patch: { entry: "A" } });
    client.send({ type: "patchState", room, patch: { entry: "B" } });
    expect(await offlinePlan).toMatchObject({
      plan: [{ id: "offline-plan" }],
      planVersion: 2,
    });
    const latestState = nextClientMessage(
      client,
      "state",
      (message) => (message.state as { entry?: string })?.entry === "B",
    );
    expect((await latestState).state).toEqual({ entry: "B" });

    const follower = await connect(url, "observer");
    const followerJoined = nextMessage(follower, "joined");
    follower.send(JSON.stringify({ type: "join", room }));
    expect((await followerJoined).state).toEqual({ entry: "B" });
  });

  it("keeps the previous room after a rejected creation", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-create-rejected-"),
    );
    directories.push(dataDir);
    let rejectCreate = false;
    const { url } = await setup(dataDir, {
      canCreate: () => !rejectCreate,
    });
    const client = new LiveClient({
      url,
      WebSocket,
      token: () => "device-a",
    });
    clients.push(client);
    await waitForConnected(client, true);
    const created = nextClientMessage(client, "created");
    const joined = nextClientMessage(client, "joined");
    client.send({ type: "create", plan: [] });
    const room = String((await created).room);
    await joined;

    rejectCreate = true;
    const denied = nextClientMessage(
      client,
      "error",
      (message) => message.code === "forbidden",
    );
    client.send({ type: "create", plan: [] });
    expect((await denied).code).toBe("forbidden");

    const state = nextClientMessage(
      client,
      "state",
      (message) =>
        (message.state as { entry?: string } | undefined)?.entry === "after",
    );
    client.send({
      type: "patchState",
      room,
      patch: { entry: "after" },
    });
    expect((await state).state).toEqual({ entry: "after" });
  });

  it("coalesces offline plan edits across an interleaved state patch", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-client-plan-queue-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir);
    const instances: WebSocket[] = [];
    class TrackingSocket extends WebSocket {
      constructor(address: string, protocols?: string | string[]) {
        super(address, protocols);
        instances.push(this);
      }
    }
    const client = new LiveClient({
      url,
      WebSocket: TrackingSocket as unknown as SocketConstructor,
      token: () => "device-a",
    });
    clients.push(client);
    await waitForConnected(client, true);
    const created = nextClientMessage(client, "created");
    const joined = nextClientMessage(client, "joined");
    client.send({ type: "create", plan: [{ id: "initial" }] });
    const room = String((await created).room);
    expect(await joined).toMatchObject({ planVersion: 1 });

    const offline = waitForConnected(client, false);
    instances[0]!.terminate();
    await offline;
    const seen: SocketMessage[] = [];
    const unsubscribe = client.subscribe((message) => seen.push(message));
    const updatedPlan = nextClientMessage(
      client,
      "plan",
      (message) =>
        Array.isArray(message.plan) &&
        (message.plan[0] as { id?: string })?.id === "plan-b",
    );
    const updatedState = nextClientMessage(
      client,
      "state",
      (message) => (message.state as { entry?: string })?.entry === "patched",
    );

    client.send({
      type: "setPlan",
      room,
      entries: [{ id: "plan-a" }],
    });
    client.send({ type: "patchState", room, patch: { entry: "patched" } });
    client.send({
      type: "setPlan",
      room,
      entries: [{ id: "plan-b" }],
    });

    expect(await updatedState).toMatchObject({
      state: { entry: "patched" },
    });
    expect(await updatedPlan).toMatchObject({
      plan: [{ id: "plan-b" }],
      planVersion: 2,
    });
    expect(seen.some((message) => message.type === "plan_conflict")).toBe(
      false,
    );
    expect(live.listRooms()).toMatchObject([
      { id: room, plan: [{ id: "plan-b" }] },
    ]);
    unsubscribe();
  });

  it("does not queue explicitly unqueued plan edits while disconnected", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-client-no-queue-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir);
    const instances: WebSocket[] = [];
    class TrackingSocket extends WebSocket {
      constructor(address: string, protocols?: string | string[]) {
        super(address, protocols);
        instances.push(this);
      }
    }
    const client = new LiveClient({
      url,
      WebSocket: TrackingSocket as unknown as SocketConstructor,
      token: () => "device-a",
    });
    clients.push(client);
    await waitForConnected(client, true);
    const created = nextClientMessage(client, "created");
    const joined = nextClientMessage(client, "joined");
    client.send({ type: "create", plan: [{ id: "initial" }] });
    const room = String((await created).room);
    await joined;

    const offline = waitForConnected(client, false);
    instances[0]!.terminate();
    await offline;
    expect(() =>
      client.send(
        {
          type: "setPlan",
          room,
          baseVersion: 1,
          entries: [{ id: "offline" }],
        },
        { queue: false },
      ),
    ).toThrow("Live connection is not open");

    const rejoined = nextClientMessage(client, "joined");
    await waitForConnected(client, true);
    expect(await rejoined).toMatchObject({
      plan: [{ id: "initial" }],
    });
    expect(live.listRooms()).toMatchObject([
      { id: room, plan: [{ id: "initial" }] },
    ]);
  });

  it("replays the final reordered plan before selecting its new entry", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "musicociel-live-client-plan-order-"),
    );
    directories.push(dataDir);
    const { live, url } = await setup(dataDir, {
      validateState: (state, plan) =>
        Boolean(
          state &&
          typeof state === "object" &&
          Array.isArray(plan) &&
          plan.some(
            (entry) =>
              (entry as { id?: string }).id ===
              (state as { entry?: string }).entry,
          ),
        ),
    });
    const instances: WebSocket[] = [];
    class TrackingSocket extends WebSocket {
      constructor(address: string, protocols?: string | string[]) {
        super(address, protocols);
        instances.push(this);
      }
    }
    const client = new LiveClient({
      url,
      WebSocket: TrackingSocket as unknown as SocketConstructor,
      token: () => "device-a",
    });
    clients.push(client);
    await waitForConnected(client, true);
    const created = nextClientMessage(client, "created");
    const joined = nextClientMessage(client, "joined");
    client.send({ type: "create", plan: [{ id: "original" }] });
    const room = String((await created).room);
    await joined;

    const offline = waitForConnected(client, false);
    instances[0]!.terminate();
    await offline;
    const seen: SocketMessage[] = [];
    const unsubscribe = client.subscribe((message) => seen.push(message));
    const updatedPlan = nextClientMessage(
      client,
      "plan",
      (message) =>
        Array.isArray(message.plan) &&
        (message.plan[0] as { id?: string })?.id === "new-song",
    );
    const updatedState = nextClientMessage(
      client,
      "state",
      (message) => (message.state as { entry?: string })?.entry === "new-song",
    );

    client.send({
      type: "setPlan",
      room,
      entries: [{ id: "original" }, { id: "new-song" }],
    });
    client.send({
      type: "patchState",
      room,
      patch: { entry: "new-song" },
    });
    client.send({
      type: "setPlan",
      room,
      entries: [{ id: "new-song" }, { id: "original" }],
    });

    expect(await updatedPlan).toMatchObject({
      plan: [{ id: "new-song" }, { id: "original" }],
      planVersion: 2,
    });
    expect(await updatedState).toMatchObject({
      state: { entry: "new-song" },
    });
    expect(seen.some((message) => message.type === "plan_conflict")).toBe(
      false,
    );
    expect(live.listRooms()).toMatchObject([
      {
        id: room,
        plan: [{ id: "new-song" }, { id: "original" }],
        currentEntry: "new-song",
      },
    ]);
    unsubscribe();
  });

  it("limits creation to the configured authorization callback", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "musicociel-live-create-"));
    directories.push(dataDir);
    const { url } = await setup(dataDir, {
      canCreate: (principal) => principal === "allowed",
    });
    const denied = await connect(url, "denied");
    const errorMessage = nextMessage(denied, "error");
    denied.send(JSON.stringify({ type: "create", plan: [] }));
    expect((await errorMessage).code).toBe("forbidden");
  });

  describe("signed room parts", () => {
    const HOUR = 60 * 60 * 1000;
    const start = Date.now();
    let time = start;

    async function signingServer(name: string) {
      const dataDir = await mkdtemp(join(tmpdir(), `musicociel-live-${name}-`));
      directories.push(dataDir);
      time = start;
      const options: Partial<LiveServerOptions> = {
        now: () => time,
        signSnapshot: (part, value) =>
          JSON.stringify({ part, value, signedAt: time }),
        verifySnapshot: (part, token) => {
          const signed = JSON.parse(token) as {
            part: string;
            value: unknown;
            signedAt: number;
          };
          return signed.part === part ? signed : undefined;
        },
      };
      return { dataDir, options, ...(await setup(dataDir, options)) };
    }

    type Parts = { plan: string; state: string };

    async function createRoom(url: string, ...ids: string[]) {
      const socket = await connect(url, "leader");
      const joined = nextMessage(socket, "joined");
      const plan = ids.map((id) => ({ id }));
      socket.send(JSON.stringify({ type: "create", plan }));
      const { room, snapshot } = await joined;
      return { socket, room: String(room), parts: snapshot as Parts };
    }

    async function change(
      socket: WebSocket,
      type: string,
      message: Record<string, unknown>,
    ): Promise<Partial<Parts>> {
      const changed = nextMessage(socket, type);
      socket.send(JSON.stringify(message));
      return (await changed).snapshot as Partial<Parts>;
    }

    async function rejoin(
      url: string,
      device: string,
      room: string,
      snapshot: unknown,
      reply = "joined",
    ) {
      const socket = await connect(url, device);
      const answer = nextMessage(socket, reply);
      socket.send(JSON.stringify({ type: "join", room, snapshot }));
      return { socket, answer: await answer };
    }

    it("sends the plan part only when the plan changes", async () => {
      const { url } = await signingServer("parts");
      const { socket, room, parts } = await createRoom(url, "a");
      expect(Object.keys(parts)).toEqual(["plan", "state"]);
      const state = await change(socket, "state", {
        type: "patchState",
        room,
        patch: { entry: "a" },
      });
      expect(Object.keys(state)).toEqual(["state"]);
      const plan = await change(socket, "plan", {
        type: "setPlan",
        room,
        baseVersion: 1,
        plan: [{ id: "a" }, { id: "b" }],
      });
      expect(Object.keys(plan)).toEqual(["plan", "state"]);
    });

    it("replaces a room restored from old parts with a newer one", async () => {
      const source = await signingServer("source");
      const { url, live } = await signingServer("restore");
      const { socket, room, parts } = await createRoom(
        source.url,
        "kept",
        "removed",
      );
      const newer = await change(socket, "plan", {
        type: "setPlan",
        room,
        baseVersion: 1,
        plan: [{ id: "kept" }],
      });
      const current = { plan: [{ id: "kept" }], planVersion: 2 };
      const follower = await rejoin(url, "follower", room, parts);
      expect(follower.answer).toMatchObject({ planVersion: 1 });
      const updated = nextMessage(follower.socket, "plan");
      expect((await rejoin(url, "leader", room, newer)).answer).toMatchObject(
        current,
      );
      expect(await updated).toMatchObject(current);
      expect((await rejoin(url, "late", room, parts)).answer).toMatchObject(
        current,
      );
      expect(live.getRoomSnapshot(room)).toMatchObject(current);
    });

    it("ignores a state signed for another plan of the same version", async () => {
      const source = await signingServer("source");
      const { url } = await signingServer("mismatch");
      const { socket, room, parts } = await createRoom(source.url, "a");
      const state = await change(socket, "state", {
        type: "patchState",
        room,
        patch: { entry: "a" },
      });
      const forked = JSON.parse(parts.plan) as { value: { plan: unknown } };
      forked.value.plan = [{ id: "other" }];
      const { answer } = await rejoin(url, "follower", room, {
        plan: JSON.stringify(forked),
        ...state,
      });
      expect(answer).toMatchObject({ plan: [{ id: "other" }], state: null });
    });

    it("accepts an old plan part while its state part is recent", async () => {
      const source = await signingServer("source");
      const { url } = await signingServer("age");
      const { socket, room, parts } = await createRoom(source.url, "a");
      for (let hours = 0; hours < 30; hours += 10) {
        time += 10 * HOUR;
        const pong = nextMessage(socket, "pong");
        socket.send(JSON.stringify({ type: "ping", room }));
        await pong;
      }
      const { state } = await change(socket, "state", {
        type: "patchState",
        room,
        patch: { entry: "a" },
      });
      await rejoin(url, "old", room, parts, "error");
      const { answer } = await rejoin(url, "recent", room, { ...parts, state });
      expect(answer).toMatchObject({ planVersion: 1, state: { entry: "a" } });
    });

    it("never reopens an ended room, even after a restart", async () => {
      const first = await signingServer("ended");
      const { socket, room, parts } = await createRoom(first.url, "a");
      const copy = first.live.getRoomSnapshot(room)!;
      const ended = nextMessage(socket, "ended");
      socket.send(JSON.stringify({ type: "end", room }));
      await ended;
      expect(first.live.listEndedRooms()).toEqual({ [room]: start });

      const { url, live } = await setup(first.dataDir, first.options);
      const { answer } = await rejoin(url, "late", room, parts, "error");
      expect(answer.code).toBe("not_found");
      expect(await live.applyRemoteSnapshot(copy)).toBe(false);
      expect(live.listRooms()).toEqual([]);
      expect(await live.applyRemoteEnd(room)).toBe(false);

      time += 30 * 24 * HOUR;
      expect(live.listEndedRooms()).toEqual({});
    });

    it("ends its copy of a room that another server ended", async () => {
      const { url, live } = await signingServer("remote-end");
      const { socket, room } = await createRoom(url, "a");
      const ended = nextMessage(socket, "ended");
      expect(await live.applyRemoteEnd(room, start - HOUR)).toBe(true);
      await ended;
      expect(await live.applyRemoteEnd("never-seen", start)).toBe(true);
      expect(live.listEndedRooms()).toEqual({
        [room]: start - HOUR,
        "never-seen": start,
      });
    });
  });
});
