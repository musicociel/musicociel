import { sections } from "@musicociel/chordpro";
import { parseSong, parseSongOrEmpty } from "../../core/index.js";
import { LiveClient } from "@musicociel/live/client";
import type { SocketConstructor, SocketMessage } from "@musicociel/live/client";
import type { SessionPlanEntry, SessionState } from "../../protocol/index.js";
import {
  isInlinePlanEntry,
  isLibraryPlanEntry,
  sessionMaxSlideLines,
} from "../../protocol/index.js";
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
import {
  clientArrangementIO,
  isMusicocielPath,
  loadLibrarySong,
} from "./arrangement.js";
import { isLocalLibraryId, localRepositories } from "#lib/local-repositories";
import {
  getLocalSession,
  isLocalSessionId,
  LOCAL_SESSIONS_STORAGE_KEY,
  openLocalSessionChannel,
  openRemoteOfflineMirrorChannel,
  songTextKey,
  type LocalSessionBroadcastMessage,
  type RemoteOfflineMirrorMessage,
} from "#lib/local-sessions";
import { BrowserPublicationStore } from "#lib/storage";
import type { BroadcastLiveChannel } from "@musicociel/live/client";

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
  const stores = $state<Array<[string, BrowserPublicationStore]>>([]);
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
  let localChannel:
    BroadcastLiveChannel<LocalSessionBroadcastMessage> | undefined;
  let mirrorChannel:
    BroadcastLiveChannel<RemoteOfflineMirrorMessage> | undefined;
  let localSongTexts: Record<string, string> = {};
  let loadedSourceKey = "";
  let loadingSourceKey = "";
  let disposed = false;
  let starting = false;
  let startupRetryDelay = 250;
  let startupRetryTimer: number | undefined;
  let unsubscribeMessages = () => {};
  let unsubscribeConnection = () => {};
  let unsubscribeLocal = () => {};
  let unsubscribeMirror = () => {};

  function storeFor(library: string) {
    let store = stores.find(([key]) => key === library)?.[1];
    if (!store) {
      store = new BrowserPublicationStore(library);
      stores.push([library, store]);
    }
    return store;
  }

  function entrySourceKey(entry: SessionPlanEntry): string {
    if (isInlinePlanEntry(entry)) {
      return `${entry.id}\0inline\0${entry.leadsheet.type}\0${entry.leadsheet.content}`;
    }
    return `${entry.id}\0${entry.library ?? ""}\0${entry.path ?? ""}\0${entry.commit ?? ""}`;
  }

  /** Resolves arrangement entries to their effective song content. */
  async function resolveProjectorSong(
    library: string,
    path: string,
    commit: string,
    text: string,
  ): Promise<{
    text: string;
    contentPath: string;
    format?: "chordpro" | "opensong";
  }> {
    if (!isMusicocielPath(path)) return { text, contentPath: path };
    const loaded = await loadLibrarySong(library, path, {
      text,
      readFile: (lib, file) => {
        if (lib === library && isLocalLibraryId(lib)) {
          return localRepositories.init().then(async () => {
            const backend = localRepositories.get(lib);
            if (!backend) throw new Error(`Local library not found: ${lib}`);
            return backend.readText(file);
          });
        }
        return lib === library
          ? loadPinnedSongSource(lib, file, commit, storeFor(lib))
          : clientArrangementIO().read(lib, file);
      },
    });
    return {
      text: loaded.text,
      contentPath: loaded.contentPath,
      ...(loaded.format ? { format: loaded.format } : {}),
    };
  }

  function loadCurrentSong() {
    const entry = liveEntry;
    if (!entry) {
      loadedSourceKey = "";
      loadingSourceKey = "";
      return;
    }
    const sourceKey = entrySourceKey(entry);
    if (sourceKey === loadedSourceKey || sourceKey === loadingSourceKey) return;
    if (isInlinePlanEntry(entry)) {
      const parsed = parseSongOrEmpty(
        "",
        entry.leadsheet.content,
        entry.leadsheet.type,
      );
      if ("error" in parsed)
        console.warn("Could not parse inline projector song", parsed.error);
      songContents[entry.id] = { sourceKey, song: parsed.song };
      loadedSourceKey = sourceKey;
      return;
    }
    if (!isLibraryPlanEntry(entry)) return;
    const cachedLocalText =
      localSongTexts[songTextKey(entry.library, entry.path)];
    if (cachedLocalText !== undefined) {
      void resolveProjectorSong(
        entry.library,
        entry.path,
        entry.commit,
        cachedLocalText,
      ).then((loaded) => {
        const parsed = parseSongOrEmpty(
          loaded.contentPath,
          loaded.text,
          loaded.format,
        );
        if ("error" in parsed)
          console.warn("Could not parse projector song", parsed.error);
        songContents[entry.id] = { sourceKey, song: parsed.song };
        loadedSourceKey = sourceKey;
      });
      return;
    }
    loadingSourceKey = sourceKey;
    const loadPromise = isLocalLibraryId(entry.library)
      ? localRepositories.init().then(async () => {
          const backend = localRepositories.get(entry.library);
          if (!backend)
            throw new Error(`Local library not found: ${entry.library}`);
          return await backend.readText(entry.path);
        })
      : loadPinnedSongSource(
          entry.library,
          entry.path,
          entry.commit,
          storeFor(entry.library),
        );
    void loadPromise
      .then(async (text) => {
        if (loadingSourceKey === sourceKey) loadingSourceKey = "";
        const currentEntry = liveEntry;
        const currentSourceKey = currentEntry
          ? entrySourceKey(currentEntry)
          : "";
        if (currentSourceKey !== sourceKey) return;
        const loaded = await resolveProjectorSong(
          entry.library,
          entry.path,
          entry.commit,
          text,
        );
        const parsed = parseSongOrEmpty(
          loaded.contentPath,
          loaded.text,
          loaded.format,
        );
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
      isLocalSessionId(state.room) ||
      disposed ||
      client ||
      starting ||
      state.accessRevoked ||
      state.sessionEnded
    )
      return;
    starting = true;
    try {
      if (disposed || client) return;
      clearStartupRetry();
      startupRetryDelay = 250;
      const nextClient = new LiveClient({
        url: `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
        WebSocket: WebSocket as unknown as SocketConstructor,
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

  function refreshLocalSessionFromStorage() {
    if (
      !state.room ||
      !isLocalSessionId(state.room) ||
      disposed ||
      state.accessRevoked ||
      state.sessionEnded
    )
      return;
    const persisted = getLocalSession(state.room);
    if (!persisted) {
      state.sessionEnded = true;
      state.connected = false;
      clearProjectorSession();
      return;
    }
    state.connected = true;
    localSongTexts = { ...localSongTexts, ...persisted.songTexts };
    state.snapshot = { plan: persisted.plan, state: persisted.state };
    loadCurrentSong();
  }

  function retryConnection() {
    if (disposed || state.accessRevoked || state.sessionEnded) return;
    if (isLocalSessionId(state.room)) {
      refreshLocalSessionFromStorage();
      return;
    }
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
    if (state.accessRevoked || state.sessionEnded || !state.room) return;
    if (isLocalSessionId(state.room)) {
      if (storageKey === LOCAL_SESSIONS_STORAGE_KEY || storageKey === null) {
        refreshLocalSessionFromStorage();
      }
      return;
    }
    if (state.connected || storageKey !== sessionSnapshotStorageKey(state.room))
      return;
    state.snapshot = loadSessionSnapshot(state.room);
    loadCurrentSong();
  }

  function closeLocalChannels() {
    unsubscribeLocal();
    unsubscribeLocal = () => {};
    localChannel?.close();
    localChannel = undefined;
    unsubscribeMirror();
    unsubscribeMirror = () => {};
    mirrorChannel?.close();
    mirrorChannel = undefined;
  }

  function startLocalSession(room: string) {
    closeLocalChannels();
    const persisted = getLocalSession(room);
    if (!persisted) {
      state.sessionEnded = true;
      state.connected = false;
      return;
    }
    state.connected = true;
    localSongTexts = { ...persisted.songTexts };
    state.snapshot = { plan: persisted.plan, state: persisted.state };
    loadCurrentSong();

    localChannel = openLocalSessionChannel(room);
    unsubscribeLocal = localChannel.subscribe((msg) => {
      if (msg.type === "ended" && msg.room === room) {
        state.sessionEnded = true;
        clearProjectorSession();
        return;
      }
      if (msg.type === "update" && msg.session.id === room) {
        localSongTexts = { ...localSongTexts, ...msg.session.songTexts };
        state.snapshot = {
          plan: msg.session.plan,
          state: msg.session.state,
        };
        loadCurrentSong();
      }
    });
  }

  function startRemoteMirror(room: string) {
    mirrorChannel = openRemoteOfflineMirrorChannel(room);
    unsubscribeMirror = mirrorChannel.subscribe((msg) => {
      if (
        msg.type !== "mirror" ||
        msg.room !== room ||
        state.connected ||
        state.accessRevoked ||
        state.sessionEnded
      )
        return;
      if (msg.songTexts) {
        localSongTexts = { ...localSongTexts, ...msg.songTexts };
      }
      state.snapshot = {
        plan: msg.plan ?? state.snapshot.plan,
        state: msg.state ?? state.snapshot.state,
      };
      loadCurrentSong();
    });
  }

  function setRoom(room: string) {
    if (room === state.room) return;
    const oldRoom = state.room;
    clearStartupRetry();
    unsubscribeMessages();
    unsubscribeConnection();
    closeLocalChannels();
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
    localSongTexts = {};
    state.snapshot =
      room && !isLocalSessionId(room)
        ? loadSessionSnapshot(room)
        : { plan: [], state: null };
    songContents = {};
    loadedSourceKey = "";
    loadingSourceKey = "";
    if (room) {
      if (isLocalSessionId(room)) {
        startLocalSession(room);
      } else {
        loadCurrentSong();
        startRemoteMirror(room);
        void startClient();
      }
    }
  }

  function mount() {
    window.addEventListener("online", retryConnection);
    window.addEventListener("storage", syncSnapshotFromStorage);
    document.addEventListener("visibilitychange", retryWhenVisible);
    if (initialRoom) setRoom(initialRoom);
    return () => {
      disposed = true;
      window.removeEventListener("online", retryConnection);
      window.removeEventListener("storage", syncSnapshotFromStorage);
      document.removeEventListener("visibilitychange", retryWhenVisible);
      clearStartupRetry();
      unsubscribeMessages();
      unsubscribeConnection();
      closeLocalChannels();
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
