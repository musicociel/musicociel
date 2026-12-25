<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { sections } from "@musicociel/chordpro";
  import { parseSong, parseSongOrEmpty } from "../../../core/index.js";
  import { LiveClient } from "@musicociel/live/client";
  import type {
    SocketConstructor,
    SocketMessage,
  } from "@musicociel/live/client";
  import type {
    SessionPlanEntry,
    SessionState,
  } from "../../../protocol/index.js";
  import { sessionMaxSlideLines } from "../../../protocol/index.js";
  import { deviceToken, ensureDevice } from "#lib/api";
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
  import * as m from "#lib/paraglide/messages.js";
  import SongText from "#lib/SongText.svelte";
  import ProjectorExitControl from "#lib/ui/ProjectorExitControl.svelte";

  const room = $derived(page.url.searchParams.get("room") ?? "");
  let connected = $state(false);
  let accessRevoked = $state(false);
  let sessionEnded = $state(false);
  let snapshot = $state({
    plan: [] as SessionPlanEntry[],
    state: null as SessionState | null,
  });
  let client: LiveClient | undefined;
  let loadedSourceKey = "";
  let loadingSourceKey = "";
  const stores = new SvelteMap<string, IndexedDbPublicationStore>();
  const songContents = new SvelteMap<
    string,
    { sourceKey: string; song: ReturnType<typeof parseSong> }
  >();
  const liveEntry = $derived(
    snapshot.plan.find((entry) => entry.id === snapshot.state?.entry),
  );
  const currentContent = $derived(
    liveEntry ? songContents.get(liveEntry.id) : undefined,
  );
  const currentSong = $derived(currentContent?.song);
  const sectionList = $derived(
    currentSong
      ? sections(currentSong, {
          maxLines: sessionMaxSlideLines(snapshot.state),
        })
      : [],
  );
  const visibleSection = $derived(
    clampSlideSection(
      sessionSlideSection(snapshot.state, liveEntry?.id ?? ""),
      sectionList.length,
    ),
  );

  function storeFor(library: string) {
    let store = stores.get(library);
    if (!store) {
      store = new IndexedDbPublicationStore(library);
      stores.set(library, store);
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
        songContents.set(entry.id, {
          sourceKey,
          song: parsed.song,
        });
        loadedSourceKey = sourceKey;
      })
      .catch((cause: unknown) => {
        if (loadingSourceKey === sourceKey) loadingSourceKey = "";
        console.warn("Could not load projector song", cause);
      });
  }

  function clearProjectorSession() {
    snapshot = { plan: [], state: null };
    loadedSourceKey = "";
    loadingSourceKey = "";
    songContents.clear();
    if (room) {
      clearSessionSnapshot(room, localStorage);
      clearCurrentSession(room);
    }
    client?.close();
  }

  function applyMessage(message: SocketMessage) {
    if (accessRevoked || sessionEnded) return;
    if (isRevokedJoinError(message, true)) {
      accessRevoked = true;
      clearProjectorSession();
      return;
    }
    if (message.type === "ended" || isEndedJoinError(message, true)) {
      sessionEnded = true;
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
    snapshot = applySessionMessage(snapshot, message);
    if (room) saveSessionSnapshot(room, snapshot);
    loadCurrentSong();
  }

  onMount(() => {
    let disposed = false;
    let starting = false;
    let startupRetryDelay = 250;
    let startupRetryTimer: number | undefined;
    let unsubscribeMessages = () => {};
    let unsubscribeConnection = () => {};
    const clearStartupRetry = () => {
      if (startupRetryTimer === undefined) return;
      window.clearTimeout(startupRetryTimer);
      startupRetryTimer = undefined;
    };
    const scheduleStartupRetry = () => {
      if (
        disposed ||
        client ||
        accessRevoked ||
        sessionEnded ||
        startupRetryTimer !== undefined
      )
        return;
      const delay = startupRetryDelay;
      startupRetryDelay = Math.min(startupRetryDelay * 2, 5_000);
      startupRetryTimer = window.setTimeout(() => {
        startupRetryTimer = undefined;
        void startClient();
      }, delay);
    };
    const startClient = async () => {
      if (
        !room ||
        disposed ||
        client ||
        starting ||
        accessRevoked ||
        sessionEnded
      )
        return;
      starting = true;
      try {
        await ensureDevice();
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
          connected = value;
          if (!value || joined) return;
          joined = true;
          nextClient.send({ type: "join", room });
        });
      } catch (cause) {
        if (!disposed) {
          console.error("Could not connect projector", cause);
          scheduleStartupRetry();
        }
      } finally {
        starting = false;
      }
    };
    const retryConnection = () => {
      if (disposed || accessRevoked || sessionEnded) return;
      if (client) client.retryNow();
      else {
        clearStartupRetry();
        void startClient();
      }
    };
    const retryWhenVisible = () => {
      if (document.visibilityState === "visible") retryConnection();
    };
    const syncSnapshotFromStorage = (event: Event) => {
      const storageKey = (event as Event & { key?: string | null }).key;
      if (
        connected ||
        accessRevoked ||
        sessionEnded ||
        !room ||
        storageKey !== sessionSnapshotStorageKey(room)
      )
        return;
      snapshot = loadSessionSnapshot(room);
      loadCurrentSong();
    };
    window.addEventListener("online", retryConnection);
    window.addEventListener("storage", syncSnapshotFromStorage);
    document.addEventListener("visibilitychange", retryWhenVisible);

    if (room) {
      snapshot = loadSessionSnapshot(room);
      loadCurrentSong();
    }
    void startClient();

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
      for (const store of stores.values()) void store.close().catch(() => {});
    };
  });
</script>

<svelte:head>
  <title>{m.projector()} · {m.appName()}</title>
</svelte:head>

<div class="projector-screen" data-connected={connected}>
  {#if accessRevoked}
    <div
      class="grid h-full place-items-center px-6 text-center text-white"
      role="status"
    >
      <div class="grid gap-3">
        <h1 class="text-xl font-semibold">{m.sessionAccessDenied()}</h1>
        <a class="font-semibold underline" href="/">{m.goHome()}</a>
      </div>
    </div>
  {:else if sessionEnded}
    <div
      class="grid h-full place-items-center px-6 text-center text-white"
      role="status"
    >
      <div class="grid gap-3">
        <h1 class="text-xl font-semibold">{m.sessionEnded()}</h1>
        <a class="font-semibold underline" href="/">{m.goHome()}</a>
      </div>
    </div>
  {:else}
    <ProjectorExitControl />
    {#if !connected}
      <span
        class="fixed right-3 top-3 z-10 h-2 w-2 rounded-full bg-red-500"
        role="status"
        aria-label={m.disconnected()}
      ></span>
    {/if}
    {#if liveEntry && currentSong}
      <SongText
        song={currentSong}
        maxLines={sessionMaxSlideLines(snapshot.state)}
        onlySection={visibleSection}
        showChords={false}
        fontSize={72}
        autoFit
        showCommentSections
      />
    {/if}
  {/if}
</div>
