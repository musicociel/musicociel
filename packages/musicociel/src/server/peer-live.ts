import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { validatePrimaryUrl, verifyPeerToken } from "./peer.js";

export interface PeerLiveRoomSnapshot {
  id: string;
  created: number;
  createdBy?: string;
  title?: string;
  plan: unknown;
  planVersion: number;
  state: unknown;
  lastActivity: number;
}

export interface SnapshotSignerLike {
  sign(purpose: string, payload: string): string;
  verify(purpose: string, signed: string): string | undefined;
}

const SNAPSHOT_PURPOSE = "live_snapshot";
const MAX_SNAPSHOT_AGE_MS = 24 * 60 * 60 * 1000;

export function signLiveSnapshot(
  signer: SnapshotSignerLike,
  snapshot: PeerLiveRoomSnapshot,
  now: () => number = Date.now,
): string {
  const payload = Buffer.from(
    JSON.stringify({ v: 1, t: now(), s: snapshot }),
    "utf8",
  ).toString("base64url");
  return signer.sign(SNAPSHOT_PURPOSE, payload);
}

export function verifyLiveSnapshot(
  signer: SnapshotSignerLike,
  token: string,
  now: () => number = Date.now,
): PeerLiveRoomSnapshot | undefined {
  const raw = signer.verify(SNAPSHOT_PURPOSE, token);
  if (!raw) return undefined;
  try {
    const decoded = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as { v?: unknown; t?: unknown; s?: unknown };
    if (decoded.v !== 1 || typeof decoded.t !== "number") return undefined;
    if (now() - decoded.t > MAX_SNAPSHOT_AGE_MS) return undefined;
    const snap = decoded.s as Partial<PeerLiveRoomSnapshot> | undefined;
    if (
      !snap ||
      typeof snap !== "object" ||
      typeof snap.id !== "string" ||
      !snap.id ||
      typeof snap.created !== "number" ||
      typeof snap.planVersion !== "number" ||
      typeof snap.lastActivity !== "number"
    ) {
      return undefined;
    }
    return snap as PeerLiveRoomSnapshot;
  } catch {
    return undefined;
  }
}

type PeerRelayMessage =
  | { type: "hello"; origin: string; rooms: PeerLiveRoomSnapshot[] }
  | { type: "room_snapshot"; origin: string; snapshot: PeerLiveRoomSnapshot }
  | { type: "room_ended"; origin: string; roomId: string }
  | {
      type: "sync_hint";
      origin: string;
      target: "admin" | "library";
      library?: string;
    };

const MAX_PEER_BUFFERED_BYTES = 4 * 1024 * 1024;

function safeSend(socket: WebSocket, message: PeerRelayMessage): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > MAX_PEER_BUFFERED_BYTES) {
    socket.terminate();
    return;
  }
  try {
    socket.send(JSON.stringify(message));
  } catch {
    // Ignore transient socket write failures; reconnect handles resync.
  }
}

export interface PeerLiveHubOptions {
  peerId: string;
  token: string | undefined;
  listSnapshots: () => PeerLiveRoomSnapshot[];
  applySnapshot: (snapshot: PeerLiveRoomSnapshot) => Promise<boolean>;
  applyEnd: (roomId: string) => Promise<boolean>;
}

export interface PeerLiveHub {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  broadcastSnapshot(snapshot: PeerLiveRoomSnapshot): void;
  broadcastEnd(roomId: string): void;
  broadcastSyncHint(target: "admin" | "library", library?: string): void;
  close(): Promise<void>;
}

export function createPeerLiveHub(options: PeerLiveHubOptions): PeerLiveHub {
  const wss = new WebSocketServer({ noServer: true });
  const peers = new Set<WebSocket>();

  function forward(message: PeerRelayMessage, exclude?: WebSocket): void {
    for (const peer of peers) {
      if (peer === exclude) continue;
      safeSend(peer, message);
    }
  }

  wss.on("connection", (ws) => {
    peers.add(ws);
    safeSend(ws, {
      type: "hello",
      origin: options.peerId,
      rooms: options.listSnapshots(),
    });

    ws.on("message", (raw) => {
      void (async () => {
        let msg: PeerRelayMessage;
        try {
          msg = JSON.parse(String(raw)) as PeerRelayMessage;
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== "string") return;
        if (msg.origin === options.peerId) return;

        if (msg.type === "hello" && Array.isArray(msg.rooms)) {
          for (const snap of msg.rooms) {
            await options.applySnapshot(snap).catch(() => undefined);
          }
          return;
        }
        if (msg.type === "room_snapshot" && msg.snapshot) {
          const applied = await options
            .applySnapshot(msg.snapshot)
            .catch(() => false);
          if (applied) forward(msg, ws);
          return;
        }
        if (msg.type === "room_ended" && typeof msg.roomId === "string") {
          const applied = await options.applyEnd(msg.roomId).catch(() => false);
          if (applied) forward(msg, ws);
        }
      })();
    });

    ws.on("close", () => {
      peers.delete(ws);
    });
    ws.on("error", () => {
      peers.delete(ws);
    });
  });

  return {
    handleUpgrade(req, socket, head) {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://localhost");
      } catch {
        return false;
      }
      if (url.pathname !== "/api/peer/live") return false;
      if (!verifyPeerToken(req, options.token)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return true;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
      return true;
    },
    broadcastSnapshot(snapshot) {
      forward({
        type: "room_snapshot",
        origin: options.peerId,
        snapshot,
      });
    },
    broadcastEnd(roomId) {
      forward({
        type: "room_ended",
        origin: options.peerId,
        roomId,
      });
    },
    broadcastSyncHint(target, library) {
      forward({
        type: "sync_hint",
        origin: options.peerId,
        target,
        ...(library ? { library } : {}),
      });
    },
    async close() {
      for (const peer of peers) peer.terminate();
      peers.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

export interface PeerLiveClientOptions {
  peerId: string;
  primaryUrl: string;
  token: string;
  listSnapshots: () => PeerLiveRoomSnapshot[];
  applySnapshot: (snapshot: PeerLiveRoomSnapshot) => Promise<boolean>;
  applyEnd: (roomId: string) => Promise<boolean>;
  onSyncHint?: (target: "admin" | "library", library?: string) => void;
}

export interface PeerLiveClient {
  sendSnapshot(snapshot: PeerLiveRoomSnapshot): void;
  sendEnd(roomId: string): void;
  isConnected(): boolean;
  close(): void;
}

export function createPeerLiveClient(
  options: PeerLiveClientOptions,
): PeerLiveClient {
  const baseUrl = validatePrimaryUrl(options.primaryUrl);
  const wsUrl = `${baseUrl.replace(/^http/u, "ws")}/api/peer/live`;

  let socket: WebSocket | undefined;
  let closed = false;
  let retryMs = 250;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  function scheduleReconnect(): void {
    if (closed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      connect();
    }, retryMs);
    retryTimer.unref?.();
    retryMs = Math.min(retryMs * 2, 10_000);
  }

  function connect(): void {
    if (closed) return;
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${options.token}` },
    });
    socket = ws;

    ws.on("open", () => {
      retryMs = 250;
      safeSend(ws, {
        type: "hello",
        origin: options.peerId,
        rooms: options.listSnapshots(),
      });
    });

    ws.on("message", (raw) => {
      void (async () => {
        let msg: PeerRelayMessage;
        try {
          msg = JSON.parse(String(raw)) as PeerRelayMessage;
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== "string") return;
        if (msg.origin === options.peerId) return;

        if (msg.type === "hello" && Array.isArray(msg.rooms)) {
          for (const snap of msg.rooms) {
            await options.applySnapshot(snap).catch(() => undefined);
          }
          return;
        }
        if (msg.type === "room_snapshot" && msg.snapshot) {
          await options.applySnapshot(msg.snapshot).catch(() => undefined);
          return;
        }
        if (msg.type === "room_ended" && typeof msg.roomId === "string") {
          await options.applyEnd(msg.roomId).catch(() => undefined);
          return;
        }
        if (msg.type === "sync_hint") {
          options.onSyncHint?.(msg.target, msg.library);
        }
      })();
    });

    ws.on("close", () => {
      if (socket === ws) socket = undefined;
      scheduleReconnect();
    });
    ws.on("error", () => {
      ws.terminate();
    });
  }

  connect();

  return {
    sendSnapshot(snapshot) {
      if (socket) {
        safeSend(socket, {
          type: "room_snapshot",
          origin: options.peerId,
          snapshot,
        });
      }
    },
    sendEnd(roomId) {
      if (socket) {
        safeSend(socket, {
          type: "room_ended",
          origin: options.peerId,
          roomId,
        });
      }
    },
    isConnected: () => Boolean(socket && socket.readyState === WebSocket.OPEN),
    close() {
      closed = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      socket?.terminate();
      socket = undefined;
    },
  };
}
