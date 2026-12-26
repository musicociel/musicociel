import { sections } from "@musicociel/chordpro";
import { parseSong, parseSongOrEmpty } from "../../core/index.js";
import { LiveClient } from "@musicociel/live/client";
import type { SocketConstructor, SocketMessage } from "@musicociel/live/client";
import type { SessionPlanEntry, SessionState } from "../../protocol/index.js";
import { sessionMaxSlideLines } from "../../protocol/index.js";
import { deviceToken, loadExistingDevice } from "#lib/api";
import {
  applySessionMessage,
  clampSlideSection,
  clearSessionSnapshot,
  isEndedJoinError,
  isRevokedJoinError,
  loadSessionSnapshot,
  saveSessionSnapshot,
  sessionSlideSection,
  sessionSnapshotStorageKey,
} from "#lib/session-state";
import { clearCurrentSession } from "#lib/current-session";
import { loadPinnedSongSource } from "#lib/session-loading";
import { IndexedDbPublicationStore } from "#lib/storage";

export function createProjectorSession(initialRoom = "") {
  const state = $state({
    room: "",
    connected: false,
    accessRevoked: false,
    sessionEnded: false,
    snapshot: {
      plan: [] as SessionPlanEntry[],
      state: null as SessionState | null,
    },
  });
  const stores = $state<Array<[string, IndexedDbPublicationStore]>>([]);
  let songContents = $state<
    Record<string, { sourceKey: string; song: ReturnType<typeof parseSong> }>
  >({});
  const liveEntry = $derived(
    state.snapshot.plan.find(
      (entry) => entry.id === state.snapshot.state?.entry,
    ),
  );
  const currentContent = $derived(
    liveEntry ? songContents[liveEntry.id] : undefined,
  );
  const currentSong = $derived(currentContent?.song);
  const maxLines = $derived(sessionMaxSlideLines(state.snapshot.state));
  const sectionCount = $derived(
    currentSong ? sections(currentSong, { maxLines }).length : 0,
  );
  const visibleSection = $derived(
    clampSlideSection(
      sessionSlideSection(state.snapshot.state, liveEntry?.id ?? ""),
      sectionCount,
    ),
  );

  let client: LiveClient | undefined;
  let loadedSourceKey = "";
  let loadingSourceKey = "";
  let disposed = false;
  let starting = false;
  let startupRetryDelay = 250;
  let startupRetryTimer: number | undefined;
  let unsubscribeMessages = () => {};
  let unsubscribeConnection = () => {};

  function storeFor(library: string) {
    let store = stores.find(([key]) => key === library)?.[1];
    if (!store) {
      store = new IndexedDbPublicationStore(library);
      stores.push([library, store]);
    }
    return store;
  }

  function loadCurrentSong() {
    const entry = liveEntry;
    if (!entry) {
      loadedSourceKey = "";
      loadingSourceKey = "";
      return;
    }
    const sourceKey = `${entry.id}\0${entry.library}\0${entry.path}\0${entry.commit}`;
    if (sourceKey === loadedSourceKey || sourceKey === loadingSourceKey) return;
    loadingSourceKey = sourceKey;
    void loadPinnedSongSource(
      entry.library,
      entry.path,
      entry.commit,
      storeFor(entry.library),
    )
      .then((text) => {
        if (loadingSourceKey === sourceKey) loadingSourceKey = "";
        const currentEntry = liveEntry;
        const currentSourceKey = currentEntry
          ? `${currentEntry.id}\0${currentEntry.library}\0${currentEntry.path}\0${currentEntry.commit}`
          : "";
        if (currentSourceKey !== sourceKey) return;
        const parsed = parseSongOrEmpty(entry.path, text);
        if ("error" in parsed)
          console.warn("Could not parse projector song", parsed.error);
        songContents[entry.id] = { sourceKey, song: parsed.song };
        loadedSourceKey = sourceKey;
      })
      .catch((cause: unknown) => {
        if (loadingSourceKey === sourceKey) loadingSourceKey = "";
        console.warn("Could not load projector song", cause);
      });
  }

  function clearProjectorSession() {
    state.snapshot = { plan: [], state: null };
    loadedSourceKey = "";
    loadingSourceKey = "";
    songContents = {};
    if (state.room) {
      clearSessionSnapshot(state.room, localStorage);
      clearCurrentSession(state.room);
    }
    client?.close();
  }

  function applyMessage(message: SocketMessage) {
    if (state.accessRevoked || state.sessionEnded) return;
    if (isRevokedJoinError(message, true)) {
      state.accessRevoked = true;
      clearProjectorSession();
      return;
    }
    if (message.type === "ended" || isEndedJoinError(message, true)) {
      state.sessionEnded = true;
      clearProjectorSession();
      return;
    }
    if (
      message.type !== "joined" &&
      message.type !== "plan" &&
      message.type !== "state" &&
      message.type !== "ended"
    )
      return;
    state.snapshot = applySessionMessage(state.snapshot, message);
    if (state.room) saveSessionSnapshot(state.room, state.snapshot);
    loadCurrentSong();
  }

  function clearStartupRetry() {
    if (startupRetryTimer === undefined) return;
    window.clearTimeout(startupRetryTimer);
    startupRetryTimer = undefined;
  }

  function scheduleStartupRetry() {
    if (
      disposed ||
      client ||
      state.accessRevoked ||
      state.sessionEnded ||
      startupRetryTimer !== undefined
    )
      return;
    const delay = startupRetryDelay;
    startupRetryDelay = Math.min(startupRetryDelay * 2, 5_000);
    startupRetryTimer = window.setTimeout(() => {
      startupRetryTimer = undefined;
      void startClient();
    }, delay);
  }

  async function startClient() {
    if (
      !state.room ||
      disposed ||
      client ||
      starting ||
      state.accessRevoked ||
      state.sessionEnded
    )
      return;
    starting = true;
    try {
      await loadExistingDevice();
      if (disposed || client) return;
      clearStartupRetry();
      startupRetryDelay = 250;
      const nextClient = new LiveClient({
        url: `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
        WebSocket: WebSocket as unknown as SocketConstructor,
        token: deviceToken,
      });
      client = nextClient;
      unsubscribeMessages = nextClient.subscribe(applyMessage);
      let joined = false;
      unsubscribeConnection = nextClient.connected.subscribe((value) => {
        state.connected = value;
        if (!value || joined) return;
        joined = true;
        nextClient.send({ type: "join", room: state.room });
      });
    } catch (cause) {
      if (!disposed) {
        console.error("Could not connect projector", cause);
        scheduleStartupRetry();
      }
    } finally {
      starting = false;
    }
  }

  function retryConnection() {
    if (disposed || state.accessRevoked || state.sessionEnded) return;
    if (client) client.retryNow();
    else {
      clearStartupRetry();
      void startClient();
    }
  }

  function retryWhenVisible() {
    if (document.visibilityState === "visible") retryConnection();
  }

  function syncSnapshotFromStorage(event: Event) {
    const storageKey = (event as Event & { key?: string | null }).key;
    if (
      state.connected ||
      state.accessRevoked ||
      state.sessionEnded ||
      !state.room ||
      storageKey !== sessionSnapshotStorageKey(state.room)
    )
      return;
    state.snapshot = loadSessionSnapshot(state.room);
    loadCurrentSong();
  }

  function setRoom(room: string) {
    if (room === state.room) return;
    const oldRoom = state.room;
    clearStartupRetry();
    unsubscribeMessages();
    unsubscribeConnection();
    client?.close();
    client = undefined;
    if (oldRoom) {
      clearSessionSnapshot(oldRoom, localStorage);
      clearCurrentSession(oldRoom);
    }
    state.room = room;
    state.connected = false;
    state.accessRevoked = false;
    state.sessionEnded = false;
    state.snapshot = room
      ? loadSessionSnapshot(room)
      : { plan: [], state: null };
    songContents = {};
    loadedSourceKey = "";
    loadingSourceKey = "";
    if (room) {
      loadCurrentSong();
      void startClient();
    }
  }

  function mount() {
    window.addEventListener("online", retryConnection);
    window.addEventListener("storage", syncSnapshotFromStorage);
    document.addEventListener("visibilitychange", retryWhenVisible);
    setRoom(initialRoom);
    return () => {
      disposed = true;
      window.removeEventListener("online", retryConnection);
      window.removeEventListener("storage", syncSnapshotFromStorage);
      document.removeEventListener("visibilitychange", retryWhenVisible);
      clearStartupRetry();
      unsubscribeMessages();
      unsubscribeConnection();
      client?.close();
      client = undefined;
      for (const [, store] of stores) void store.close().catch(() => {});
    };
  }

  return {
    state,
    get liveEntry() {
      return liveEntry;
    },
    get currentSong() {
      return currentSong;
    },
    get visibleSection() {
      return visibleSection;
    },
    get maxLines() {
      return maxLines;
    },
    setRoom,
    mount,
  };
}
