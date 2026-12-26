import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { validatePrimaryUrl, type PeerAuthenticator } from "./peer.js";

export interface PeerLiveRoomSnapshot {
  id: string;
  created: number;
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

export function signLiveSnapshot(
  signer: SnapshotSignerLike,
  part: "plan" | "state",
  value: unknown,
): string {
  const payload = Buffer.from(
    JSON.stringify({ v: 1, t: Date.now(), s: value }),
    "utf8",
  ).toString("base64url");
  return signer.sign(`live_${part}`, payload);
}

export function verifyLiveSnapshot(
  signer: SnapshotSignerLike,
  part: "plan" | "state",
  token: string,
): { value: unknown; signedAt: number } | undefined {
  const raw = signer.verify(`live_${part}`, token);
  if (!raw) return undefined;
  try {
    const { v, t, s } = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as { v?: unknown; t?: unknown; s?: unknown };
    return v === 1 && typeof t === "number"
      ? { value: s, signedAt: t }
      : undefined;
  } catch {
    return undefined;
  }
}

type PeerRelayMessage =
  | {
      type: "hello";
      origin: string;
      rooms: PeerLiveRoomSnapshot[];
      ended?: Record<string, number>;
    }
  | { type: "room_snapshot"; origin: string; snapshot: PeerLiveRoomSnapshot }
  | { type: "room_ended"; origin: string; roomId: string; endedAt?: number }
  | {
      type: "sync_hint";
      origin: string;
      target: "admin" | "library";
      library?: string;
    };

/** Ends the rooms that the other server ended while disconnected. */
async function applyEndedRooms(
  ended: Record<string, number> | undefined,
  applyEnd: PeerLiveHubOptions["applyEnd"],
  onApplied?: (roomId: string, endedAt: number) => void,
): Promise<void> {
  for (const [roomId, endedAt] of Object.entries(ended ?? {})) {
    if (typeof endedAt !== "number") continue;
    if (await applyEnd(roomId, endedAt).catch(() => false))
      onApplied?.(roomId, endedAt);
  }
}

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
  authenticatePeer: PeerAuthenticator;
  listSnapshots: () => PeerLiveRoomSnapshot[];
  applySnapshot: (snapshot: PeerLiveRoomSnapshot) => Promise<boolean>;
  listEnded: () => Record<string, number>;
  applyEnd: (roomId: string, endedAt?: number) => Promise<boolean>;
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

  wss.on(
    "connection",
    (ws: WebSocket, _req: IncomingMessage, peerId: string) => {
      peers.add(ws);
      safeSend(ws, {
        type: "hello",
        origin: options.peerId,
        rooms: options.listSnapshots(),
        ended: options.listEnded(),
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
          msg.origin = peerId;

          if (msg.type === "hello" && Array.isArray(msg.rooms)) {
            await applyEndedRooms(
              msg.ended,
              options.applyEnd,
              (roomId, endedAt) =>
                forward(
                  { type: "room_ended", origin: peerId, roomId, endedAt },
                  ws,
                ),
            );
            for (const snapshot of msg.rooms) {
              const applied = await options
                .applySnapshot(snapshot)
                .catch(() => false);
              if (applied)
                forward(
                  { type: "room_snapshot", origin: peerId, snapshot },
                  ws,
                );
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
            const applied = await options
              .applyEnd(msg.roomId, msg.endedAt)
              .catch(() => false);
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
    },
  );

  return {
    handleUpgrade(req, socket, head) {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://localhost");
      } catch {
        return false;
      }
      if (url.pathname !== "/api/peer/live") return false;
      const peerId = options.authenticatePeer(req);
      if (typeof peerId === "number") {
        socket.write(
          `HTTP/1.1 ${peerId === 403 ? "403 Forbidden" : "401 Unauthorized"}\r\n\r\n`,
        );
        socket.destroy();
        return true;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, peerId);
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
  allowHttp?: boolean | undefined;
  token: string;
  listSnapshots: () => PeerLiveRoomSnapshot[];
  applySnapshot: (snapshot: PeerLiveRoomSnapshot) => Promise<boolean>;
  listEnded: () => Record<string, number>;
  applyEnd: (roomId: string, endedAt?: number) => Promise<boolean>;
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
  const baseUrl = validatePrimaryUrl(options.primaryUrl, options.allowHttp);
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
        ended: options.listEnded(),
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
          // Either server may have changed while the connection was down.
          options.onSyncHint?.("admin");
          await applyEndedRooms(msg.ended, options.applyEnd);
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
          await options
            .applyEnd(msg.roomId, msg.endedAt)
            .catch(() => undefined);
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
