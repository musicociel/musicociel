export interface SocketMessage {
  type: string;
  [key: string]: unknown;
}

export interface SocketConstructor {
  new (
    url: string,
    protocols?: string | string[],
  ): {
    readyState: number;
    send(data: string): void;
    close(): void;
    addEventListener(type: string, listener: (event: any) => void): void;
  };
}

interface PendingMutation {
  message: Record<string, unknown>;
  room?: string;
}

export class ObservableValue<T> {
  private listeners = new Set<(value: T) => void>();
  constructor(private value: T) {}
  get(): T {
    return this.value;
  }
  set(value: T): void {
    this.value = value;
    for (const listener of this.listeners) listener(value);
  }
  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    listener(this.value);
    return () => this.listeners.delete(listener);
  }
}

export class LiveClient {
  readonly connected = new ObservableValue(false);
  private listeners = new Set<(message: SocketMessage) => void>();
  private socket?: InstanceType<SocketConstructor>;
  private rejoinMessage: Record<string, unknown> | undefined;
  private pendingJoin: Record<string, unknown> | undefined;
  private pendingCreate = false;
  private pendingMutations: PendingMutation[] = [];
  private planVersions = new Map<string, number>();
  /** Signed parts of each room, by name, to reopen it on another server. */
  private snapshots = new Map<string, Record<string, unknown>>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPingAt: number | undefined;
  private lastPongAt: number | undefined;
  private joined = false;
  private closed = false;
  private retry = 250;

  constructor(
    private options: {
      url: string;
      WebSocket: SocketConstructor;
      token?: string | (() => string | undefined);
      maxRetryMs?: number;
      pingIntervalMs?: number;
      pongTimeoutMs?: number;
    },
  ) {
    this.connect();
  }

  subscribe(listener: (message: SocketMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(
    message: Record<string, unknown>,
    options: { queue?: boolean } = {},
  ): void {
    if (this.closed) throw new Error("Live connection is closed");
    const queueMutations = options.queue !== false;
    const messageRoom =
      typeof message.room === "string"
        ? message.room
        : typeof this.rejoinMessage?.room === "string"
          ? this.rejoinMessage.room
          : undefined;
    const outgoing =
      message.type === "setPlan" && typeof message.baseVersion !== "number"
        ? {
            ...message,
            baseVersion: this.planVersions.get(messageRoom ?? "") ?? 0,
          }
        : message;
    if (outgoing.type === "leave") {
      if (messageRoom) this.snapshots.delete(messageRoom);
      this.rejoinMessage = undefined;
      this.pendingJoin = undefined;
      this.joined = false;
      this.pendingMutations = [];
      this.pendingCreate = false;
    }
    if (outgoing.type === "join") this.pendingJoin = outgoing;
    const socket = this.socket;
    if (!socket || socket.readyState !== 1 || !this.connected.get()) {
      if (outgoing.type === "join") return;
      if (queueMutations && this.queueMutation(outgoing)) return;
      throw new Error("Live connection is not open");
    }
    if (!this.joined) {
      if (queueMutations && this.queueMutation(outgoing)) return;
      if (
        !queueMutations &&
        (outgoing.type === "patchState" || outgoing.type === "setPlan")
      )
        throw new Error("Live connection has not joined");
    }
    socket.send(JSON.stringify(outgoing));
    if (outgoing.type === "create") this.pendingCreate = true;
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.stopHeartbeat();
    this.socket?.close();
    this.connected.set(false);
  }

  retryNow(): void {
    if (this.closed || this.connected.get()) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retry = 250;
    if (this.socket && this.socket.readyState !== 3) return;
    this.connect();
  }

  private queueMutation(message: Record<string, unknown>): boolean {
    if (message.type !== "patchState" && message.type !== "setPlan")
      return false;
    const room =
      typeof message.room === "string"
        ? message.room
        : typeof this.rejoinMessage?.room === "string"
          ? this.rejoinMessage.room
          : undefined;
    if (message.type === "setPlan") {
      const previousIndex = this.pendingMutations.findIndex(
        (pending) =>
          pending.message.type === "setPlan" && pending.room === room,
      );
      if (previousIndex >= 0) {
        const previous = this.pendingMutations[previousIndex]!.message;
        this.pendingMutations[previousIndex] = {
          message: {
            ...message,
            baseVersion:
              typeof previous.baseVersion === "number"
                ? previous.baseVersion
                : message.baseVersion,
          },
          ...(room ? { room } : {}),
        };
        return true;
      }
    }
    const previous = this.pendingMutations.at(-1);
    if (
      message.type === "patchState" &&
      previous?.message.type === "patchState" &&
      previous.room === room &&
      previous.message.patch &&
      typeof previous.message.patch === "object" &&
      message.patch &&
      typeof message.patch === "object"
    ) {
      previous.message = {
        ...message,
        patch: {
          ...(previous.message.patch as Record<string, unknown>),
          ...(message.patch as Record<string, unknown>),
        },
      };
    } else {
      this.pendingMutations.push({
        message,
        ...(room ? { room } : {}),
      });
    }
    return true;
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.heartbeatTimer = undefined;
    this.pongTimer = undefined;
    this.lastPingAt = undefined;
    this.lastPongAt = undefined;
  }

  private startHeartbeat(socket: InstanceType<SocketConstructor>): void {
    this.stopHeartbeat();
    const timeout = this.options.pongTimeoutMs ?? 5_000;
    this.heartbeatTimer = setInterval(() => {
      if (this.socket !== socket || socket.readyState !== 1) return;
      if (this.lastPingAt !== undefined && this.lastPongAt === undefined) {
        if (Date.now() - this.lastPingAt >= timeout) {
          if (this.pongTimer) clearTimeout(this.pongTimer);
          this.pongTimer = undefined;
          this.connected.set(false);
          socket.close();
        }
        return;
      }
      const pingAt = Date.now();
      this.lastPingAt = pingAt;
      this.lastPongAt = undefined;
      let timer: ReturnType<typeof setTimeout>;
      const checkTimeout = () => {
        if (this.pongTimer === timer) this.pongTimer = undefined;
        if (
          this.socket !== socket ||
          this.lastPingAt !== pingAt ||
          this.lastPongAt !== undefined
        )
          return;
        const remaining = timeout - (Date.now() - pingAt);
        if (remaining > 0) {
          timer = setTimeout(checkTimeout, remaining);
          this.pongTimer = timer;
          return;
        }
        this.connected.set(false);
        socket.close();
      };
      timer = setTimeout(checkTimeout, timeout);
      this.pongTimer = timer;
      try {
        socket.send(JSON.stringify({ type: "ping", t0: pingAt }));
      } catch {
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = undefined;
        this.connected.set(false);
        socket.close();
        return;
      }
    }, this.options.pingIntervalMs ?? 5_000);
  }

  private flushPendingMutations(
    socket: InstanceType<SocketConstructor>,
    room: unknown,
  ): void {
    if (socket.readyState !== 1) return;
    const pendingMessages = this.pendingMutations.splice(0);
    for (let index = 0; index < pendingMessages.length; index++) {
      const pending = pendingMessages[index]!;
      if (pending.room !== undefined && pending.room !== room) continue;
      const message = pending.message;
      const payload =
        typeof room === "string" && message.room === undefined
          ? { ...message, room }
          : message;
      try {
        socket.send(JSON.stringify(payload));
      } catch {
        this.pendingMutations.unshift(...pendingMessages.slice(index));
        socket.close();
        return;
      }
    }
  }

  private connect(): void {
    if (this.closed) return;
    const tokenOption = this.options.token;
    const token =
      typeof tokenOption === "function" ? tokenOption() : tokenOption;
    const protocols = token
      ? ["musicociel", `musicociel.bearer.${token}`]
      : ["musicociel"];
    const socket = new this.options.WebSocket(this.options.url, protocols);
    this.socket = socket;
    socket.addEventListener("open", () => {
      this.retry = 250;
      this.connected.set(true);
      this.startHeartbeat(socket);
      const join = this.pendingJoin ?? this.rejoinMessage;
      if (join) {
        const joinRoom = typeof join.room === "string" ? join.room : undefined;
        const snapshot = joinRoom ? this.snapshots.get(joinRoom) : undefined;
        socket.send(JSON.stringify(snapshot ? { ...join, snapshot } : join));
      }
    });
    socket.addEventListener("message", (event) => {
      try {
        const parsed = JSON.parse(
          typeof event.data === "string" ? event.data : String(event.data),
        ) as SocketMessage;
        const room =
          typeof parsed.room === "string"
            ? parsed.room
            : typeof this.rejoinMessage?.room === "string"
              ? this.rejoinMessage.room
              : undefined;
        if (
          room &&
          ["joined", "plan", "plan_conflict"].includes(parsed.type) &&
          typeof parsed.planVersion === "number"
        )
          this.planVersions.set(room, parsed.planVersion);
        if (parsed.type === "plan_conflict" && room) {
          this.pendingMutations = this.pendingMutations.filter(
            (pending) =>
              pending.message.type !== "setPlan" || pending.room !== room,
          );
        }
        if (parsed.type === "created" && typeof parsed.room === "string") {
          this.pendingCreate = false;
          this.rejoinMessage = {
            type: "join",
            room: parsed.room,
          };
          this.pendingJoin = undefined;
          this.pendingMutations = [];
          this.joined = false;
        }
        if (
          parsed.type === "pong" &&
          this.socket === socket &&
          this.lastPingAt !== undefined &&
          this.lastPongAt === undefined &&
          (typeof parsed.t0 !== "number" || parsed.t0 === this.lastPingAt)
        ) {
          this.lastPongAt = Date.now();
          if (this.pongTimer) clearTimeout(this.pongTimer);
          this.pongTimer = undefined;
        }
        if (parsed.type === "joined") {
          if (this.pendingJoin && parsed.room === this.pendingJoin.room) {
            this.rejoinMessage = this.pendingJoin;
            this.pendingJoin = undefined;
          }
          this.joined = true;
          this.flushPendingMutations(socket, parsed.room);
        }
        if (parsed.type === "error") {
          if (this.pendingCreate) this.pendingCreate = false;
          if (this.pendingJoin) this.pendingJoin = undefined;
        }
        if (
          room &&
          ["joined", "plan", "state"].includes(parsed.type) &&
          parsed.snapshot &&
          typeof parsed.snapshot === "object"
        ) {
          this.snapshots.set(room, {
            ...this.snapshots.get(room),
            ...parsed.snapshot,
          });
        }
        if (parsed.type === "ended") {
          if (room) this.snapshots.delete(room);
          this.rejoinMessage = undefined;
          this.pendingJoin = undefined;
          this.joined = false;
          this.pendingMutations = [];
          this.pendingCreate = false;
        }
        for (const listener of this.listeners) listener(parsed);
      } catch {
        return;
      }
    });
    socket.addEventListener("close", () => {
      this.stopHeartbeat();
      this.joined = false;
      this.connected.set(false);
      if (this.closed) return;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.connect();
      }, this.retry);
      this.retry = Math.min(this.retry * 2, this.options.maxRetryMs ?? 5_000);
    });
    socket.addEventListener("error", () => socket.close());
  }
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
}

export interface BroadcastChannelConstructor {
  new (name: string): BroadcastChannelLike;
}

export class BroadcastLiveChannel<TMessage = SocketMessage> {
  readonly connected = new ObservableValue(true);
  private listeners = new Set<(message: TMessage) => void>();
  private channel: BroadcastChannelLike | undefined;
  private closed = false;
  private readonly onMessage = (event: { data: unknown }) => {
    if (this.closed) return;
    for (const listener of this.listeners) listener(event.data as TMessage);
  };

  constructor(
    readonly name: string,
    ChannelImpl:
      BroadcastChannelConstructor | undefined = typeof BroadcastChannel ===
    "function"
      ? (BroadcastChannel as unknown as BroadcastChannelConstructor)
      : undefined,
  ) {
    if (ChannelImpl) {
      this.channel = new ChannelImpl(name);
      this.channel.addEventListener("message", this.onMessage);
    }
  }

  subscribe(listener: (message: TMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(message: TMessage, options?: { echo?: boolean }): void {
    if (this.closed) throw new Error("Broadcast channel is closed");
    this.channel?.postMessage(message);
    if (options?.echo) {
      for (const listener of this.listeners) listener(message);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.channel?.removeEventListener("message", this.onMessage);
    this.channel?.close();
    this.channel = undefined;
    this.connected.set(false);
    this.listeners.clear();
  }
}
