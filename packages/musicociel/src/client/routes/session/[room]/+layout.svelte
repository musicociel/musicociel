<script lang="ts">
  import { storeChordNameStyle, storedChordNameStyle } from "#lib/chord-style";
  import { abcScoreSystemIndexAt, type AbcScoreSystemRange } from "#lib/abc";
  import { confirmAction } from "#lib/confirm.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { SvelteMap } from "svelte/reactivity";
  import { onMount, setContext, type Snippet } from "svelte";
  import {
    INLINE_EDITING,
    NEW_ENTRY,
    type InlineEditing,
  } from "../../inline-editing.js";
  import { SESSION_MANAGE, type SessionManage } from "./context.js";
  import JoinNamePrompt from "./JoinNamePrompt.svelte";
  import SaveAsSetlistDrawer from "./SaveAsSetlistDrawer.svelte";
  import SessionSongsDrawer from "./SessionSongsDrawer.svelte";
  import { planFromSetlist } from "#lib/session-plan";
  import { buildInlineSessionEntry } from "#lib/current-list";
  import {
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    ListMusic,
    RefreshCw,
    Settings2,
    X,
  } from "@lucide/svelte";
  import { metadata, sections } from "@musicociel/chordpro";
  import {
    parseSong,
    parseSongOrEmpty,
    songFormat,
  } from "../../../../core/index.js";
  import { inlineLeadsheetTypeForSongFormat } from "#lib/inline-leadsheet";
  import type { InlineLeadsheet } from "@musicociel/format";
  import { BroadcastLiveChannel, LiveClient } from "@musicociel/live/client";
  import type { SocketConstructor } from "@musicociel/live/client";
  import type { LiveParticipant } from "@musicociel/live";
  import {
    canEditLocalSongLibrary,
    isLocalLibraryId,
    localRepositories,
  } from "#lib/local-repositories";
  import {
    createLocalSession,
    endLocalSession,
    getLocalSession,
    isLocalSessionId,
    LOCAL_SONG_COMMIT,
    openLocalSessionChannel,
    openRemoteOfflineMirrorChannel,
    saveLocalSession,
    songTextKey,
    type LocalSessionBroadcastMessage,
    type RemoteOfflineMirrorMessage,
  } from "#lib/local-sessions";
  import { openProjectorWindow } from "#lib/projector-window";
  import {
    DEFAULT_MAX_SLIDE_LINES,
    isInlinePlanEntry,
    isLibraryPlanEntry,
    sessionMaxSlideLines,
  } from "../../../../protocol/index.js";
  import type {
    SessionPlanEntry,
    SessionState,
  } from "../../../../protocol/index.js";
  import {
    appBaseUrl,
    appLink,
    appLinkParams,
    browserFetch,
    defaultGuestName,
    getLibraries,
    hasLibraryRight,
    isDefaultGuestName,
    loadApiConfig,
    loadUiConfig,
    renameDevice,
    type ApiConfig,
    type LibraryHead,
  } from "#lib/api";
  import {
    cachePinnedSongSource,
    loadPinnedSongSource as loadPinnedSessionSong,
  } from "#lib/session-loading";
  import * as m from "#lib/paraglide/messages.js";
  import { formatDateTime } from "#lib/format-date";
  import { isLoopbackHostname, usableServerUrls } from "#lib/session-links";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    currentSessionRecordAfterJoin,
    clearCurrentSession,
    getCurrentSession,
    LOCAL_SESSION_RIGHTS,
    readCurrentSession,
    refreshCurrentSessionRecord,
    setCurrentSession,
    showCurrentSessionToast,
    type CurrentSessionRecord,
  } from "#lib/current-session";
  import {
    clampKeyTranspose,
    defaultSongFontSize,
    effectiveSourceKey,
    displayedSongKey as displayedKeyForChords,
    isScoreOnlySong,
    notationForChordNameStyle,
    SCORE_ZOOM_DEFAULT,
    scoreZoomFromStorage,
    songDisplayModeFromStorage,
    songFontSizeFromStorage,
    type ChordNameStyle,
    type SongDisplayMode,
  } from "#lib/song-layout";
  import { capoFromInput } from "#lib/capo";
  import {
    applySessionMessage,
    clearPendingPlanEdit,
    clearSessionSnapshot,
    clearSessionEntryViewSetting,
    clampSlideSection,
    confirmedPlanEntryId,
    completedSessionPlanPreloadKey,
    loadPendingPlanEdit,
    loadSessionSnapshot,
    nextSessionEntryId,
    pendingPlanEntriesAfterAcknowledgement,
    preloadSessionPlan,
    sessionPlanContentKey,
    rememberSessionEntryViewSettings,
    savePendingPlanEdit,
    saveSessionSnapshot,
    sessionEntryViewSettings,
    sessionEntryViewSettingsKey,
    sessionPlanEntryFromSource,
    sessionSongActions,
    sessionPlanRowActions,
    mergePlanKeyCapoDraft,
    isEndedJoinError,
    sessionEntryTitle,
    hasKeyboardModifiers,
    hasOpenKeyboardOverlay,
    isRevokedJoinError,
    pageDirectionFromKeyboardEvent,
    sessionSlideSection,
    sessionSlideSourcePosition,
    shouldIgnoreSessionShortcut,
    viewedEntryAfterLiveChange,
  } from "#lib/session-state";
  import type { GlobalSearchSong } from "#lib/global-search";
  import type {
    PendingSessionPlanEdit,
    SessionEntryViewSettings,
  } from "#lib/session-state";
  import { BrowserPublicationStore } from "#lib/storage";
  import EntryOptionsDrawer from "#lib/EntryOptionsDrawer.svelte";
  import { moveToIndex } from "#lib/drag-reorder";
  import type { SongListItem } from "#lib/SongListEditor.svelte";
  import ProjectorExitControl from "#lib/ui/ProjectorExitControl.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import SongControls from "#lib/SongControls.svelte";
  import SongText from "#lib/SongText.svelte";
  import StepperControl from "@musicociel/ui/StepperControl.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import SongHeaderIdentity from "#lib/SongHeaderIdentity.svelte";
  import SongMetadataDrawer from "#lib/SongMetadataDrawer.svelte";
  import {
    closeSongMetadataDrawer,
    openSongMetadataDrawer,
    songMetadataDrawerOpen,
  } from "../../song-metadata-drawer.js";
  import IconButton from "@musicociel/ui/IconButton.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";

  let { children }: { children: Snippet } = $props();
  const onSubRoute = $derived(page.route.id !== "/session/[room]");
  const routeRoom = $derived(page.params.room ?? "");
  const isProjector = $derived(
    appLinkParams(page.url.hash).get("display") === "projector",
  );
  let activeRoom = $state("");
  let joinedSuccessfully = false;
  let snapshot = $state({
    plan: [] as SessionPlanEntry[],
    state: null as SessionState | null,
  });
  let planVersion = $state(0);
  let apiConfig = $state<ApiConfig>();
  let sessionRights = $state<string[]>([]);
  let currentDeviceId = $state("");
  let deviceName = $state(defaultGuestName());
  let pseudoDraft = $state("");
  let joinNamePromptOpen = $state(false);
  let accessRevoked = $state(false);
  let joiningSession = $state(false);
  let sessionEnded = $state(false);
  let peopleRevision = $state(0);
  let linksRevision = $state(0);
  let connected = $state(false);
  let participants = $state<LiveParticipant[]>([]);
  let message = $state("");
  let viewedEntryId = $state("");
  let libraries = $state<LibraryHead[]>([]);
  let following = $state(true);
  let songPage = $state(0);
  let songPageCount = $state(1);
  let browseAnimation = $state<
    { entryId: string; direction: -1 | 1 } | undefined
  >();
  let itemPages = $state<number[]>([]);
  let sectionPages = $state<number[][]>([]);
  let scoreSystems = $state<AbcScoreSystemRange[]>([]);
  let pagedEntryId = "";
  let pagedSongKey = "";
  let serverUrls = $state<string[]>([]);
  let selectedServerUrl = $state("");
  let sessionsEnabled = $state(true);
  let localChannel:
    BroadcastLiveChannel<LocalSessionBroadcastMessage> | undefined;
  let mirrorChannel:
    BroadcastLiveChannel<RemoteOfflineMirrorMessage> | undefined;
  let unsubscribeLocal = () => {};
  let localSongTexts: Record<string, string> = {};
  const isLocalSession = $derived(
    isLocalSessionId(activeRoom || (page.params.room ?? "")),
  );
  let preloadCompleted = $state(0);
  let preloadTotal = $state(0);
  let preloadFailed = $state(false);
  let preloadedPlanKey: string | undefined;
  let preloadAttemptedPlanKey: string | undefined;
  let preloadingPlanKey: string | undefined;
  let retryPreloadKey: string | undefined;
  let preloadGeneration = 0;
  let settingsOpen = $state(false);
  const metadataOpen = $derived(songMetadataDrawerOpen(page.url.hash));
  let sessionPanelOpen = $state(false);
  let globalSearchOpen = $state(false);
  let keyCapoEntry: SessionPlanEntry | undefined = $state();
  let transpose = $state(0);
  let capo = $state(0);
  let displayMode = $state<SongDisplayMode>("chords");
  let chordNames = $state<ChordNameStyle>("source");
  let fontSize = $state(20);
  let scoreZoom = $state(SCORE_ZOOM_DEFAULT);
  const viewSettingsByEntry = new Map<
    string,
    Partial<SessionEntryViewSettings>
  >();
  let viewSettingsKey = "";
  let client: LiveClient | undefined;
  let pendingPlanEditSent = false;
  let sentPendingPlanEntries: SessionPlanEntry[] | undefined;
  let makeCurrentAfterPlanEditEntryId: string | undefined;
  const stores = new SvelteMap<string, BrowserPublicationStore>();
  const songContents = new SvelteMap<
    string,
    {
      sourceKey: string;
      text: string;
      song: ReturnType<typeof parseSong>;
    }
  >();
  const keyCapoMetadata = $derived.by(() => {
    const song = keyCapoEntry
      ? songContents.get(keyCapoEntry.id)?.song
      : undefined;
    return song ? metadata(song) : undefined;
  });
  let saveAsSetlist = $state<SaveAsSetlistDrawer>();

  const planListItems = $derived<SongListItem[]>(
    snapshot.plan.map((entry) => {
      const song = songContents.get(entry.id)?.song;
      const artist = entry.artist ?? (song ? metadata(song).artist : undefined);
      const rowActions = planRowActions(entry);
      return {
        id: entry.id,
        title: sessionEntryTitle(entry),
        artist,
        key: entry.key,
        capo: entry.capo,
        comment: entry.comment,
        libraryLabel: isLibraryPlanEntry(entry) ? entry.library : undefined,
        isInline: isInlinePlanEntry(entry),
        isActive: activeEntry?.id === entry.id,
        isLive: liveEntry?.id === entry.id,
        canMakeCurrent:
          Boolean(rowActions.makeCurrent) &&
          rowActions.makeCurrentEntryId === entry.id,
      };
    }),
  );

  const loadingSessionSongs = new SvelteMap<
    string,
    { sourceKey: string; promise: Promise<void> }
  >();
  const sessionRightNames = ["follower", "operator", "host"];

  const activeEntry = $derived(
    snapshot.plan.find(
      (entry) =>
        entry.id === (isProjector ? snapshot.state?.entry : viewedEntryId),
    ) ?? (isProjector ? undefined : snapshot.plan[0]),
  );
  const liveEntry = $derived(
    snapshot.plan.find((entry) => entry.id === snapshot.state?.entry),
  );
  const viewedContent = $derived(
    activeEntry ? songContents.get(activeEntry.id) : undefined,
  );
  const currentSong = $derived(viewedContent?.song);
  const sectionList = $derived(
    currentSong
      ? sections(currentSong, {
          maxLines: sessionMaxSlideLines(snapshot.state),
        })
      : [],
  );
  const currentMetadata = $derived(
    currentSong ? metadata(currentSong) : undefined,
  );
  const currentSongTitle = $derived(
    activeEntry
      ? (activeEntry.title ??
          currentMetadata?.title ??
          sessionEntryTitle(activeEntry))
      : m.session(),
  );
  const liveSongTitle = $derived.by(() => {
    if (!liveEntry) return "";
    const song = songContents.get(liveEntry.id)?.song;
    const liveMetadata = song ? metadata(song) : undefined;
    return (
      liveEntry.title ?? liveMetadata?.title ?? sessionEntryTitle(liveEntry)
    );
  });
  const displayedSongKey = $derived(
    displayedKeyForChords(
      currentMetadata?.key,
      activeEntry?.key,
      transpose,
      capo,
      notationForChordNameStyle(chordNames),
    ),
  );
  const activeSongLibrary = $derived(
    activeEntry && isLibraryPlanEntry(activeEntry)
      ? activeEntry.library
      : undefined,
  );
  const activeSongPath = $derived(
    activeEntry && isLibraryPlanEntry(activeEntry)
      ? activeEntry.path
      : undefined,
  );
  const activeInlineLeadsheet = $derived(
    activeEntry && isInlinePlanEntry(activeEntry)
      ? activeEntry.leadsheet
      : undefined,
  );
  const sessionDefaultKey = $derived(
    effectiveSourceKey(currentMetadata?.key, activeEntry?.key),
  );
  const sessionDefaultCapo = $derived(
    activeEntry?.capo !== undefined
      ? (capoFromInput(String(activeEntry.capo)) ?? 0)
      : (capoFromInput(String(currentMetadata?.capo ?? 0)) ?? 0),
  );
  const visibleSection = $derived(
    activeEntry?.id === liveEntry?.id && liveEntry
      ? sessionSlideSection(snapshot.state, activeEntry?.id ?? "")
      : undefined,
  );
  const liveScorePosition = $derived(
    sessionSlideSourcePosition(snapshot.state, activeEntry?.id ?? ""),
  );
  const effectiveLiveScorePosition = $derived(
    activeEntry?.id === liveEntry?.id && liveEntry
      ? (liveScorePosition ?? scoreSystems[0]?.start)
      : undefined,
  );
  const canSetSong = $derived(
    sessionRights.includes("operator") || sessionRights.includes("host"),
  );
  const canSetSlide = $derived(
    sessionRights.includes("operator") || sessionRights.includes("host"),
  );
  const canEditPlan = $derived(sessionRights.includes("host"));
  const canListParticipants = $derived(
    !isLocalSession && sessionRights.includes("host"),
  );
  const canManageRights = $derived(sessionRights.includes("host"));
  const canShare = $derived(!isLocalSession && sessionRights.includes("host"));
  const canEditSong = $derived(
    Boolean(
      activeEntry &&
      isLibraryPlanEntry(activeEntry) &&
      (isLocalLibraryId(activeEntry.library)
        ? canEditLocalSongLibrary(activeEntry.library)
        : apiConfig?.superuser ||
          apiConfig?.rights.server.includes("edit") ||
          hasLibraryRight(
            apiConfig?.rights.libraries,
            activeEntry.library,
            "edit",
          )),
    ),
  );
  const canEditActiveSong = $derived(
    Boolean(
      activeEntry &&
      ((isInlinePlanEntry(activeEntry) && canEditPlan && !sessionEnded) ||
        (isLibraryPlanEntry(activeEntry) && canEditSong)),
    ),
  );
  const canCreateSession = $derived(
    Boolean(
      apiConfig?.superuser ||
      apiConfig?.rights.server.includes("createSessions"),
    ),
  );
  const isViewingLive = $derived(
    Boolean(activeEntry && liveEntry && activeEntry.id === liveEntry.id),
  );
  const songPosition = $derived(
    snapshot.plan.findIndex((entry) => entry.id === activeEntry?.id) + 1,
  );
  const sessionScope = $derived(activeRoom ? `session:${activeRoom}` : "");

  function toggleSettings() {
    settingsOpen = !settingsOpen;
    if (settingsOpen) sessionPanelOpen = false;
    localStorage.setItem("musicociel.settingsOpen", String(settingsOpen));
  }

  function toggleSessionPanel() {
    sessionPanelOpen = !sessionPanelOpen;
    if (sessionPanelOpen) {
      settingsOpen = false;
      localStorage.setItem("musicociel.settingsOpen", "false");
    }
  }

  function storeFor(library: string): BrowserPublicationStore {
    let store = stores.get(library);
    if (!store) {
      store = new BrowserPublicationStore(library);
      stores.set(library, store);
    }
    return store;
  }

  function persistSnapshot() {
    if (!activeRoom || accessRevoked) return;
    saveSessionSnapshot(activeRoom, snapshot);
    localStorage.setItem(
      `musicociel.sessionVersion.${activeRoom}`,
      String(planVersion),
    );
  }

  function persistViewedEntry() {
    if (!activeRoom) return;
    if (viewedEntryId || !following)
      localStorage.setItem(
        `musicociel.viewed.${activeRoom}`,
        JSON.stringify({ entry: viewedEntryId, following }),
      );
    else localStorage.removeItem(`musicociel.viewed.${activeRoom}`);
  }

  function restoreViewedEntry(room: string) {
    const saved = localStorage.getItem(`musicociel.viewed.${room}`);
    if (!saved) {
      viewedEntryId = "";
      following = true;
      return;
    }
    try {
      const value: unknown = JSON.parse(saved);
      if (value && typeof value === "object") {
        const state = value as { entry?: unknown; following?: unknown };
        viewedEntryId = typeof state.entry === "string" ? state.entry : "";
        following =
          typeof state.following === "boolean" ? state.following : true;
        return;
      }
    } catch {
      viewedEntryId = saved;
      following = true;
      return;
    }
    viewedEntryId = "";
    following = true;
  }

  function reconcileViewedEntry() {
    const nextEntryId = viewedEntryAfterLiveChange(
      viewedEntryId,
      following,
      snapshot.state?.entry,
      snapshot.plan,
    );
    if (nextEntryId !== viewedEntryId) resetSongPage();
    viewedEntryId = nextEntryId;
    persistViewedEntry();
  }

  function resetSongPage() {
    songPage = 0;
    songPageCount = 1;
    itemPages = [];
    sectionPages = [];
    scoreSystems = [];
  }

  function handleSessionPageCount(pageCount: number) {
    songPageCount = Math.max(1, pageCount);
    songPage = Math.max(0, Math.min(songPageCount - 1, songPage));
  }

  function selectScorePosition(position: number) {
    if (sessionEnded || !canSetSlide || !isViewingLive || !liveEntry) return;
    if (!Number.isInteger(position) || position < 0) return;
    following = true;
    persistViewedEntry();
    patchState({
      slide: {
        entry: liveEntry.id,
        section: visibleSection ?? 0,
        sourcePosition: position,
      },
    });
  }

  function alignedScoreSystems() {
    return displayMode === "score" &&
      scoreSystems.length > 0 &&
      scoreSystems.length === itemPages.length
      ? scoreSystems
      : [];
  }

  function selectScorePositionForPage(pageNumber: number): boolean {
    const systems = alignedScoreSystems();
    if (!systems.length) return false;
    const targetIndex = itemPages.findIndex(
      (itemPage) => itemPage === pageNumber,
    );
    const position = targetIndex >= 0 ? systems[targetIndex]?.start : undefined;
    if (position === undefined) return false;
    selectScorePosition(position);
    return true;
  }

  function advanceScorePosition(direction: -1 | 1): boolean {
    const systems = alignedScoreSystems();
    if (!systems.length) return false;
    let targetIndex = -1;
    if (direction > 0) {
      targetIndex = itemPages.findIndex((itemPage) => itemPage > songPage);
    } else {
      const previousPage = Math.max(
        ...itemPages.filter((itemPage) => itemPage < songPage),
      );
      if (Number.isFinite(previousPage)) {
        targetIndex = itemPages.findIndex(
          (itemPage) => itemPage === previousPage,
        );
      }
    }
    const position = targetIndex >= 0 ? systems[targetIndex]?.start : undefined;
    if (position === undefined) return false;
    selectScorePosition(position);
    return true;
  }

  function liveScorePage(): number | undefined {
    if (effectiveLiveScorePosition === undefined) return undefined;
    const systems = alignedScoreSystems();
    if (!systems.length) return undefined;
    const systemIndex = abcScoreSystemIndexAt(
      systems,
      effectiveLiveScorePosition,
    );
    return systemIndex >= 0 ? itemPages[systemIndex] : undefined;
  }

  function handleSessionPageChange(
    nextPage: number,
    detail: { byUser: boolean },
  ) {
    if (
      detail.byUser &&
      canSetSlide &&
      isViewingLive &&
      selectScorePositionForPage(nextPage)
    )
      return;
    const livePages =
      visibleSection === undefined ? [] : (sectionPages[visibleSection] ?? []);
    const firstLivePage =
      visibleSection === undefined ? undefined : itemPages[visibleSection];
    const scorePage = liveScorePage();
    const isLivePage =
      scorePage !== undefined
        ? scorePage === nextPage
        : livePages.length > 0
          ? livePages.includes(nextPage)
          : firstLivePage === nextPage;
    if (
      detail.byUser &&
      following &&
      isViewingLive &&
      visibleSection !== undefined &&
      !isLivePage
    )
      stopFollowing();
  }

  function changeSessionPage(offset: number) {
    const nextPage = Math.max(
      0,
      Math.min(songPageCount - 1, songPage + offset),
    );
    if (nextPage === songPage) return;
    handleSessionPageChange(nextPage, { byUser: true });
    songPage = nextPage;
  }

  async function loadServerUrls() {
    try {
      const uiConfig = await loadUiConfig();
      if (uiConfig.features.sessions === false) {
        sessionsEnabled = false;
        serverUrls = [];
        selectedServerUrl = "";
        return;
      }
      sessionsEnabled = true;
      connectivityState.server = "online";
      serverUrls = usableServerUrls(uiConfig.features.sessions.urls);
      selectedServerUrl =
        serverUrls.find((url) => !isLoopbackHostname(new URL(url).hostname)) ??
        serverUrls[0] ??
        "";
    } catch (error) {
      connectivityState.server = "offline";
      console.error("Could not load server addresses", error);
    }
  }

  async function checkServerReachability() {
    try {
      await fetch(new URL("ui.json", location.href), { cache: "no-store" });
      connectivityState.server = "online";
    } catch (cause) {
      connectivityState.server = "offline";
      console.error("Could not check server reachability", cause);
    }
  }

  async function refreshApiConfig(): Promise<ApiConfig> {
    apiConfig = await loadApiConfig();
    currentDeviceId =
      apiConfig.user?.id ?? apiConfig.device?.id ?? currentDeviceId;
    deviceName = apiConfig.user?.name ?? apiConfig.device?.label ?? deviceName;
    return apiConfig;
  }

  async function loadSessionRights(
    room: string,
  ): Promise<CurrentSessionRecord | false | undefined> {
    if (!sessionsEnabled) return false;
    try {
      const response = await fetch("/api/sessions", {
        headers: {},
        cache: "no-store",
      });
      if (response.status === 401 || response.status === 403) return false;
      if (!response.ok) return undefined;
      const sessions = (await response.json()) as Array<{
        id: string;
        title?: string;
        created: string;
        roles?: string[];
        rights?: string[];
      }>;
      const session = sessions.find(({ id }) => id === room);
      sessionRights = session?.roles ?? session?.rights ?? [];
      if (!session) {
        clearCurrentSession(room);
        return false;
      }
      const record = {
        room,
        name:
          session.title ||
          m.sessionAt({ date: formatDateTime(session.created) }),
        rights: sessionRights,
      };
      if (!sessionEnded && !accessRevoked) {
        const refreshed = refreshCurrentSessionRecord(
          getCurrentSession(),
          record,
        );
        if (refreshed) setCurrentSession(refreshed);
      }
      return record;
    } catch {
      return undefined;
    }
  }

  function clearRevokedSession() {
    accessRevoked = true;
    joiningSession = false;
    pendingPlanEditSent = false;
    sentPendingPlanEntries = undefined;
    makeCurrentAfterPlanEditEntryId = undefined;
    sessionRights = [];
    participants = [];
    snapshot = { plan: [], state: null };
    viewedEntryId = "";
    message = "";
    if (activeRoom) {
      clearSessionSnapshot(activeRoom, localStorage);
      clearCurrentSession(activeRoom);
    }
    clearSessionContent();
    client?.close();
  }

  function samePlan(
    first: SessionPlanEntry[],
    second: SessionPlanEntry[],
  ): boolean {
    return JSON.stringify(first) === JSON.stringify(second);
  }

  function clearPendingPlan() {
    if (activeRoom) clearPendingPlanEdit(activeRoom);
    pendingPlanEditSent = false;
    sentPendingPlanEntries = undefined;
    makeCurrentAfterPlanEditEntryId = undefined;
  }

  function finishPendingPlanEdit(serverPlan: SessionPlanEntry[]) {
    const entryId = confirmedPlanEntryId(
      makeCurrentAfterPlanEditEntryId,
      serverPlan,
    );
    clearPendingPlan();
    if (entryId) makeCurrent(entryId);
  }

  function sendPendingPlanEdit(edit: PendingSessionPlanEdit) {
    if (!activeRoom || !client) return;
    try {
      client.send(
        {
          type: "setPlan",
          room: activeRoom,
          baseVersion: edit.baseVersion,
          entries: edit.entries,
        },
        { queue: false },
      );
      pendingPlanEditSent = true;
      sentPendingPlanEntries = edit.entries;
    } catch {
      pendingPlanEditSent = false;
      message = m.disconnected();
    }
  }

  function resumePendingPlanEdit(
    serverPlan: SessionPlanEntry[],
    serverVersion: number,
  ) {
    if (!activeRoom) return;
    const pending = loadPendingPlanEdit(activeRoom);
    if (!pending) {
      pendingPlanEditSent = false;
      sentPendingPlanEntries = undefined;
      return;
    }
    if (
      serverVersion > pending.baseVersion &&
      (samePlan(serverPlan, pending.entries) ||
        (sentPendingPlanEntries &&
          samePlan(serverPlan, sentPendingPlanEntries)))
    ) {
      if (samePlan(serverPlan, pending.entries)) {
        finishPendingPlanEdit(serverPlan);
        return;
      }
      const next = { baseVersion: serverVersion, entries: pending.entries };
      savePendingPlanEdit(activeRoom, next);
      pendingPlanEditSent = false;
      sentPendingPlanEntries = undefined;
      sendPendingPlanEdit(next);
      return;
    }
    if (!pendingPlanEditSent) sendPendingPlanEdit(pending);
  }

  function acknowledgePendingPlanEdit(
    serverPlan: SessionPlanEntry[],
    serverVersion: number,
  ) {
    if (!activeRoom || !pendingPlanEditSent) return;
    const pending = loadPendingPlanEdit(activeRoom);
    if (
      !pending ||
      serverVersion <= pending.baseVersion ||
      !sentPendingPlanEntries ||
      !samePlan(serverPlan, sentPendingPlanEntries)
    )
      return;
    if (samePlan(pending.entries, sentPendingPlanEntries)) {
      finishPendingPlanEdit(serverPlan);
      return;
    }
    const pendingEntries = pendingPlanEntriesAfterAcknowledgement(
      serverPlan,
      sentPendingPlanEntries,
      pending.entries,
    );
    if (!pendingEntries) return;
    snapshot = applySessionMessage(snapshot, {
      type: "plan",
      plan: pendingEntries,
    });
    reconcileViewedEntry();
    ensureCurrentEntry();
    const next = { baseVersion: serverVersion, entries: pendingEntries };
    savePendingPlanEdit(activeRoom, next);
    planVersion = serverVersion;
    pendingPlanEditSent = false;
    sentPendingPlanEntries = undefined;
    sendPendingPlanEdit(next);
  }

  function applyMessage(payload: Record<string, unknown>) {
    if (accessRevoked || (sessionEnded && payload.type !== "ended")) return;
    if (payload.type === "created") {
      activeRoom = String(payload.room ?? "");
      sessionRights = [...sessionRightNames];
      if (activeRoom) {
        mirrorChannel?.close();
        mirrorChannel = openRemoteOfflineMirrorChannel(activeRoom);
        void goto(resolve("/session/[room]", { room: activeRoom }), {
          replaceState: true,
        });
      }
    } else if (payload.type === "joined") {
      joiningSession = false;
      if (activeRoom)
        void loadSessionRights(activeRoom).then((record) => {
          if (record === false) clearRevokedSession();
          else if (record) {
            const nextRecord = currentSessionRecordAfterJoin(
              readCurrentSession(),
              record,
              joinedSuccessfully,
            );
            joinedSuccessfully = true;
            if (nextRecord) setCurrentSession(nextRecord);
          }
        });
      if (typeof payload.planVersion === "number")
        planVersion = payload.planVersion;
      if (appLinkParams(page.url.hash).get("follow") === "1") following = true;
      snapshot = applySessionMessage(snapshot, payload);
      participants = Array.isArray(payload.participants)
        ? (payload.participants as LiveParticipant[])
        : [];
      reconcileViewedEntry();
      if (!snapshot.plan.length) {
        clearSessionContent();
      } else {
        ensureCurrentEntry();
      }
      persistSnapshot();
      resumePendingPlanEdit(
        snapshot.plan,
        typeof payload.planVersion === "number"
          ? payload.planVersion
          : planVersion,
      );
      preloadPlanIfNeeded();
    } else if (payload.type === "participants") {
      participants = Array.isArray(payload.participants)
        ? (payload.participants as LiveParticipant[])
        : [];
      peopleRevision += 1;
    } else if (payload.type === "accessChanged") {
      if (activeRoom)
        void loadSessionRights(activeRoom).then((allowed) => {
          if (allowed === false) clearRevokedSession();
        });
    } else if (payload.type === "plan" || payload.type === "state") {
      if (payload.type === "plan" && typeof payload.planVersion === "number")
        planVersion = payload.planVersion;
      const previousEntryId = snapshot.state?.entry;
      snapshot = applySessionMessage(snapshot, payload);
      if (payload.type === "state" && snapshot.state?.entry !== previousEntryId)
        makeCurrentAfterPlanEditEntryId = undefined;
      reconcileViewedEntry();
      if (!snapshot.plan.length) {
        clearSessionContent();
      } else if (payload.type === "plan") {
        ensureCurrentEntry();
      }
      if (
        payload.type === "plan" &&
        typeof payload.planVersion === "number" &&
        Array.isArray(payload.plan)
      )
        acknowledgePendingPlanEdit(
          payload.plan as SessionPlanEntry[],
          payload.planVersion,
        );
      persistSnapshot();
      preloadPlanIfNeeded();
    } else if (payload.type === "plan_conflict") {
      clearPendingPlan();
      if (typeof payload.planVersion === "number")
        planVersion = payload.planVersion;
      snapshot = applySessionMessage(snapshot, {
        type: "plan",
        plan: Array.isArray(payload.plan) ? payload.plan : [],
      });
      reconcileViewedEntry();
      if (!snapshot.plan.length) clearSessionContent();
      persistSnapshot();
      preloadPlanIfNeeded();
      message = m.planConflictNotice();
    } else if (payload.type === "linksChanged") {
      peopleRevision += 1;
      linksRevision += 1;
    } else if (
      payload.type === "ended" ||
      isEndedJoinError(payload, joiningSession)
    ) {
      joiningSession = false;
      sessionEnded = true;
      clearPendingPlan();
      snapshot = applySessionMessage(snapshot, { type: "ended" });
      viewedEntryId = "";
      persistViewedEntry();
      if (activeRoom) {
        clearSessionSnapshot(activeRoom, localStorage);
        clearCurrentSession(activeRoom);
      }
      clearSessionContent();
      message = "";
      client?.close();
    } else if (isRevokedJoinError(payload, joiningSession)) {
      clearRevokedSession();
    } else if (payload.type === "error") {
      joiningSession = false;
      message = m.updateError();
    }
  }

  function restoreViewSettings(
    entry: SessionPlanEntry,
    song: ReturnType<typeof parseSong>,
  ) {
    const key = sessionEntryViewSettingsKey(
      entry.id,
      sessionSongSourceKey(entry),
      entry.capo,
    );
    if (viewSettingsKey !== key) {
      const songMetadata = metadata(song);
      const settings = sessionEntryViewSettings(viewSettingsByEntry, entry.id, {
        capo: entry.capo ?? capoFromInput(String(songMetadata.capo ?? 0)) ?? 0,
        transpose: 0,
      });
      viewSettingsKey = key;
      capo = capoFromInput(String(settings.capo)) ?? 0;
      transpose = settings.transpose;
    }
  }

  function sessionSongSourceKey(entry: SessionPlanEntry) {
    if (isInlinePlanEntry(entry)) {
      return `inline\0${entry.leadsheet.type}\0${entry.leadsheet.content}`;
    }
    return `${entry.library ?? ""}\0${entry.path ?? ""}\0${entry.commit ?? ""}`;
  }

  async function loadSessionSong(entry = activeEntry) {
    if (!entry) return;
    const sourceKey = sessionSongSourceKey(entry);
    const existing = songContents.get(entry.id);
    if (existing?.sourceKey === sourceKey) {
      if (activeEntry?.id === entry.id)
        restoreViewSettings(entry, existing.song);
      return;
    }
    if (isInlinePlanEntry(entry)) {
      const text = entry.leadsheet.content;
      const parsed = parseSongOrEmpty("", text, entry.leadsheet.type);
      songContents.set(entry.id, {
        sourceKey,
        text,
        song: parsed.song,
      });
      if ("error" in parsed) {
        console.error("Could not parse inline session song", parsed.error);
        message = m.offlineSaved();
        return;
      }
      if (activeEntry?.id === entry.id) restoreViewSettings(entry, parsed.song);
      return;
    }
    if (!isLibraryPlanEntry(entry)) return;
    let pending = loadingSessionSongs.get(entry.id);
    if (!pending || pending.sourceKey !== sourceKey) {
      const promise = (async () => {
        try {
          const text = await loadPinnedSongSource(
            entry.library,
            entry.path,
            entry.commit,
          );
          const currentEntry = snapshot.plan.find(
            (item) => item.id === entry.id,
          );
          if (!currentEntry || sessionSongSourceKey(currentEntry) !== sourceKey)
            return;
          const parsed = parseSongOrEmpty(entry.path, text);
          songContents.set(entry.id, {
            sourceKey,
            text,
            song: parsed.song,
          });
          if ("error" in parsed) {
            console.error("Could not parse session song", parsed.error);
            message = m.offlineSaved();
            return;
          }
          const currentActiveEntry = activeEntry;
          if (
            currentActiveEntry?.id === entry.id &&
            sessionSongSourceKey(currentActiveEntry) === sourceKey
          )
            restoreViewSettings(entry, parsed.song);
        } catch (cause) {
          console.error("Could not load session song", cause);
          const currentEntry = snapshot.plan.find(
            (item) => item.id === entry.id,
          );
          if (currentEntry && sessionSongSourceKey(currentEntry) === sourceKey)
            message = m.offlineSaved();
        }
      })();
      pending = { sourceKey, promise };
      loadingSessionSongs.set(entry.id, pending);
    }
    await pending.promise;
    if (loadingSessionSongs.get(entry.id) === pending)
      loadingSessionSongs.delete(entry.id);
  }

  async function loadPinnedSongSource(
    library: string,
    path: string,
    commit: string,
  ): Promise<string> {
    const cached = localSongTexts[songTextKey(library, path)];
    if (cached !== undefined) return cached;
    if (isLocalLibraryId(library)) {
      await localRepositories.init();
      const backend = localRepositories.get(library);
      if (!backend) throw new Error(`Local library not found: ${library}`);
      const text = await backend.readText(path);
      localSongTexts[songTextKey(library, path)] = text;
      return text;
    }
    const text = await loadPinnedSessionSong(
      library,
      path,
      commit,
      storeFor(library),
      browserFetch,
    );
    localSongTexts[songTextKey(library, path)] = text;
    return text;
  }

  function persistAndBroadcastLocalSession() {
    if (!isLocalSession || !activeRoom || sessionEnded) return;
    const existing = getLocalSession(activeRoom);
    const updated = {
      id: activeRoom,
      title: existing?.title ?? "",
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      state: $state.snapshot(snapshot.state ?? {}),
      plan: $state.snapshot(snapshot.plan),
      planVersion,
      songTexts: { ...localSongTexts },
    };
    saveLocalSession(updated);
    localChannel?.send({ type: "update", session: updated });
  }

  function broadcastRemoteOfflineMirror() {
    if (
      isLocalSession ||
      connected ||
      !activeRoom ||
      !(canSetSong || canSetSlide || canEditPlan)
    )
      return;
    mirrorChannel?.send({
      type: "mirror",
      room: activeRoom,
      plan: $state.snapshot(snapshot.plan),
      state: snapshot.state ? $state.snapshot(snapshot.state) : undefined,
      songTexts: { ...localSongTexts },
    });
  }

  function preloadPlanIfNeeded(retryFailed = false) {
    const plan = snapshot.plan;
    const key = sessionPlanContentKey(plan);
    if (key === preloadedPlanKey) return;
    if (key === preloadingPlanKey) {
      if (retryFailed) retryPreloadKey = key;
      return;
    }
    if (!retryFailed && key === preloadAttemptedPlanKey) return;
    preloadAttemptedPlanKey = key;
    preloadingPlanKey = key;
    const generation = ++preloadGeneration;
    void preloadPlan(plan, generation, key);
  }

  async function preloadPlan(
    plan: SessionPlanEntry[],
    generation: number,
    key: string,
  ) {
    preloadTotal = 0;
    preloadCompleted = 0;
    preloadFailed = false;
    try {
      if (!plan.length) {
        preloadedPlanKey = completedSessionPlanPreloadKey(key, []);
        return;
      }
      const needsDownload: SessionPlanEntry[] = [];
      for (const entry of plan) {
        if (!isLibraryPlanEntry(entry)) continue;
        try {
          if (
            !(await storeFor(entry.library).getSnapshot(
              entry.commit,
              entry.path,
            ))
          )
            needsDownload.push(entry);
        } catch {
          needsDownload.push(entry);
        }
      }
      if (generation !== preloadGeneration) return;
      preloadTotal = needsDownload.length;
      if (!needsDownload.length) {
        preloadedPlanKey = completedSessionPlanPreloadKey(key, []);
        return;
      }
      const result = await preloadSessionPlan(
        needsDownload,
        storeFor,
        browserFetch,
        (completed) => {
          preloadCompleted = completed;
        },
      );
      if (generation !== preloadGeneration) return;
      preloadCompleted = result.completed;
      preloadFailed = result.missing.length > 0;
      preloadedPlanKey = completedSessionPlanPreloadKey(key, result.missing);
      if (result.missing.length) message = m.offlineSaved();
    } catch {
      if (generation === preloadGeneration) {
        preloadFailed = true;
        message = m.offlineSaved();
      }
    } finally {
      if (preloadingPlanKey === key) preloadingPlanKey = undefined;
      if (retryPreloadKey === key) {
        retryPreloadKey = undefined;
        if (
          key !== preloadedPlanKey &&
          key === sessionPlanContentKey(snapshot.plan)
        )
          void Promise.resolve().then(() => preloadPlanIfNeeded(true));
      }
    }
  }

  async function libraryHead(name: string): Promise<string | undefined> {
    let head = libraries.find((item) => item.name === name)?.head;
    if (!head) {
      libraries = await getLibraries();
      head = libraries.find((item) => item.name === name)?.head;
    }
    return head;
  }

  async function startOrJoin() {
    try {
      await refreshApiConfig();
      deviceName =
        apiConfig?.user?.name ?? apiConfig?.device?.label ?? defaultGuestName();
      currentDeviceId = apiConfig?.user?.id ?? apiConfig?.device?.id ?? "";
    } catch (cause) {
      console.error("Could not load device identity", cause);
      message = m.error();
      return;
    }
    if (
      !apiConfig?.user &&
      isDefaultGuestName(deviceName) &&
      localStorage.getItem("musicociel.namePromptDone") !== "true"
    ) {
      pseudoDraft = deviceName;
      joinNamePromptOpen = true;
      return;
    }
    await continueStartOrJoin();
  }

  async function finishJoinNamePrompt(saveName: boolean) {
    if (saveName) {
      try {
        const device = await renameDevice(
          pseudoDraft.trim() || defaultGuestName(),
          "device",
        );
        deviceName = device.name;
        currentDeviceId = device.id;
      } catch {
        message = m.error();
        return;
      }
    }
    localStorage.setItem("musicociel.namePromptDone", "true");
    joinNamePromptOpen = false;
    await continueStartOrJoin();
  }

  async function continueStartOrJoin() {
    if (sessionEnded || !apiConfig) return;
    const room = routeRoom;
    activeRoom = room === "new" ? "" : room;
    if (room === "new") {
      if (!canCreateSession) {
        message = m.sessionCreationDenied();
        return;
      }
      try {
        libraries = await getLibraries();
      } catch (cause) {
        console.error("Could not load libraries for the session", cause);
        message = m.errorDetails({
          message: cause instanceof Error ? cause.message : String(cause),
        });
        return;
      }
      const query = appLinkParams(page.url.hash);
      const libraryName = query.get("library") ?? libraries[0]?.name;
      const setlistPath = query.get("setlist");
      let plan: SessionPlanEntry[] = [];
      if (libraryName && setlistPath) {
        const head = isLocalLibraryId(libraryName)
          ? LOCAL_SONG_COMMIT
          : libraries.find((item) => item.name === libraryName)?.head;
        if (head)
          plan = await planFromSetlist(libraryName, setlistPath, head, {
            remote: true,
            loadSource: loadPinnedSongSource,
            getHead: libraryHead,
          });
      }
      const title = query.get("title");
      client?.send({ type: "create", plan, ...(title ? { title } : {}) });
      return;
    }
    snapshot = loadSessionSnapshot(room);
    restoreViewedEntry(room);
    reconcileViewedEntry();
    await loadSessionSong();
    if ((await loadSessionRights(room)) === false) {
      clearRevokedSession();
      return;
    }
    joiningSession = true;
    try {
      client?.send({ type: "join", room });
    } catch (cause) {
      joiningSession = false;
      throw cause;
    }
  }

  function patchState(patch: Partial<SessionState>) {
    if (
      sessionEnded ||
      accessRevoked ||
      ("entry" in patch && !canSetSong) ||
      ("slide" in patch && !canSetSlide) ||
      ("maxSlideLines" in patch && !canEditPlan)
    )
      return;
    if ("entry" in patch && patch.entry !== makeCurrentAfterPlanEditEntryId)
      makeCurrentAfterPlanEditEntryId = undefined;
    const currentState =
      snapshot.state ?? (liveEntry ? { entry: liveEntry.id } : undefined);
    if (!currentState && !("entry" in patch) && !("maxSlideLines" in patch))
      return;
    const state = { ...(currentState ?? {}), ...patch } as SessionState;
    snapshot = { ...snapshot, state };
    reconcileViewedEntry();
    persistSnapshot();
    if (isLocalSession) {
      persistAndBroadcastLocalSession();
      return;
    }
    if (!connected) broadcastRemoteOfflineMirror();
    try {
      client?.send({ type: "patchState", room: activeRoom, patch });
    } catch {
      message = m.disconnected();
    }
  }

  function ensureCurrentEntry() {
    const firstEntry = snapshot.plan[0];
    if (!canSetSong || sessionEnded || snapshot.state?.entry || !firstEntry)
      return;
    patchState({ entry: firstEntry.id });
  }

  function makeCurrent(entryId = activeEntry?.id) {
    if (!canSetSong || !entryId) return;
    const entry = snapshot.plan.find((item) => item.id === entryId);
    if (!entry) return;
    if (activeEntry?.id !== entryId) viewEntry(entryId);
    following = true;
    persistViewedEntry();
    patchState({ entry: entryId });
  }

  function stopFollowing() {
    if (!following) return;
    following = false;
    persistViewedEntry();
  }

  function viewEntry(entryId: string) {
    if (entryId !== viewedEntryId) {
      stopFollowing();
      resetSongPage();
    }
    viewedEntryId = entryId;
    persistViewedEntry();
    const entry = snapshot.plan.find((item) => item.id === entryId);
    if (entry) void loadSessionSong(entry);
  }

  function browseSong(offset: number) {
    if (!activeEntry) return false;
    const entryId = nextSessionEntryId(snapshot.plan, activeEntry.id, offset);
    if (!entryId) return false;
    browseAnimation = { entryId, direction: offset > 0 ? 1 : -1 };
    window.setTimeout(() => {
      if (browseAnimation?.entryId === entryId) browseAnimation = undefined;
    }, 180);
    viewEntry(entryId);
    return true;
  }

  async function makeAdjacentSongCurrent(direction: -1 | 1) {
    if (!canSetSong || sessionEnded || !liveEntry) return;
    const currentLiveId = liveEntry.id;
    const liveIndex = snapshot.plan.findIndex(
      (entry) => entry.id === currentLiveId,
    );
    const targetEntry = snapshot.plan[liveIndex + direction];
    if (!targetEntry) return;
    await loadSessionSong(targetEntry);
    if (sessionEnded || !canSetSong || snapshot.state?.entry !== currentLiveId)
      return;
    const updatedLiveIndex = snapshot.plan.findIndex(
      (entry) => entry.id === currentLiveId,
    );
    if (snapshot.plan[updatedLiveIndex + direction]?.id !== targetEntry.id)
      return;
    const song = songContents.get(targetEntry.id)?.song;
    const sectionCount = song
      ? sections(song, {
          maxLines: sessionMaxSlideLines(snapshot.state),
        }).length
      : 0;
    const section = direction > 0 ? 0 : Math.max(0, sectionCount - 1);
    following = true;
    if (viewedEntryId !== targetEntry.id) resetSongPage();
    viewedEntryId = targetEntry.id;
    persistViewedEntry();
    patchState({
      entry: targetEntry.id,
      slide: { entry: targetEntry.id, section },
    });
  }

  function syncToLive() {
    if (sessionEnded || !liveEntry) return;
    if (viewedEntryId !== liveEntry.id) resetSongPage();
    following = true;
    viewedEntryId = liveEntry.id;
    persistViewedEntry();
    void loadSessionSong(liveEntry);
  }

  function setSlide(section: number) {
    if (sessionEnded || !canSetSlide || !isViewingLive || !liveEntry) return;
    const next = clampSlideSection(section, sectionList.length);
    patchState({ slide: { entry: liveEntry.id, section: next } });
  }

  function changeSlide(offset: number) {
    if (!sectionList.length || visibleSection === undefined) return;
    setSlide(visibleSection + offset);
  }

  function selectSection(section: number) {
    if (sessionEnded) return;
    const next = clampSlideSection(section, sectionList.length);
    if (isViewingLive && canSetSlide) {
      following = true;
      persistViewedEntry();
      setSlide(next);
      return;
    }
    if (canSetSong && activeEntry) {
      following = true;
      persistViewedEntry();
      patchState({
        entry: activeEntry.id,
        slide: { entry: activeEntry.id, section: next },
      });
      return;
    }
    stopFollowing();
    if ((sectionPages[next] ?? []).includes(songPage)) return;
    const targetPage = itemPages[next];
    if (targetPage !== undefined) songPage = targetPage;
  }

  function changeMode(value: SongDisplayMode) {
    displayMode = value;
    localStorage.setItem("musicociel.songMode", value);
  }

  function changeChordNames(value: ChordNameStyle) {
    chordNames = value;
    storeChordNameStyle(value);
  }

  function changeTranspose(value: number) {
    transpose = clampKeyTranspose(value);
    if (activeEntry)
      rememberSessionEntryViewSettings(viewSettingsByEntry, activeEntry.id, {
        transpose,
      });
  }

  function resetTranspose() {
    if (activeEntry)
      clearSessionEntryViewSetting(
        viewSettingsByEntry,
        activeEntry.id,
        "transpose",
      );
    transpose = 0;
  }

  function changeCapo(value: number) {
    capo = capoFromInput(String(value)) ?? 0;
    if (activeEntry)
      rememberSessionEntryViewSettings(viewSettingsByEntry, activeEntry.id, {
        capo,
      });
  }

  function resetCapo() {
    if (activeEntry)
      clearSessionEntryViewSetting(viewSettingsByEntry, activeEntry.id, "capo");
    capo = sessionDefaultCapo;
  }

  function changeFontSize(value: number) {
    fontSize = songFontSizeFromStorage(
      String(value),
      defaultSongFontSize(window.innerWidth),
    );
    localStorage.setItem("musicociel.fontSize", String(fontSize));
  }

  function changeScoreZoom(value: number) {
    scoreZoom = scoreZoomFromStorage(String(value));
    localStorage.setItem("musicociel.scoreZoom", String(scoreZoom));
  }

  function setPlan(plan: SessionPlanEntry[]) {
    if (sessionEnded || accessRevoked || !canEditPlan) return;
    const previousPending = activeRoom
      ? loadPendingPlanEdit(activeRoom)
      : undefined;
    const baseVersion = previousPending?.baseVersion ?? planVersion;
    const pending = { baseVersion, entries: plan };
    planVersion = baseVersion + 1;
    snapshot = plan.length
      ? applySessionMessage(snapshot, { type: "plan", plan })
      : { plan: [], state: null };
    reconcileViewedEntry();
    if (!plan.length) songContents.clear();
    if (isLocalSession) {
      persistAndBroadcastLocalSession();
      if (plan.length && !snapshot.state?.entry) ensureCurrentEntry();
      return;
    }
    if (activeRoom) {
      savePendingPlanEdit(activeRoom, pending);
      persistSnapshot();
    }
    if (!connected) broadcastRemoteOfflineMirror();
    if (!pendingPlanEditSent) sendPendingPlanEdit(pending);
  }

  async function addSearchSongToPlan(
    song: GlobalSearchSong,
    makeCurrentNow = false,
  ) {
    if (sessionEnded || accessRevoked || !canEditPlan) return;
    const actions = sessionSongActions(
      snapshot.plan,
      liveEntry?.id,
      song,
      sessionRights,
    );
    if (!actions.addToPlan || (makeCurrentNow && !actions.addAndMakeCurrent))
      return;
    localSongTexts[songTextKey(song.library, song.path)] =
      new TextDecoder().decode(song.bytes);
    if (!isLocalLibraryId(song.library)) {
      try {
        await cachePinnedSongSource(
          song.path,
          song.commit,
          song.bytes,
          storeFor(song.library),
        );
      } catch (cause) {
        console.warn("Could not cache added session song", cause);
      }
    }
    const id =
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    let entry: SessionPlanEntry;
    if (!isLocalSession && isLocalLibraryId(song.library)) {
      const detectedFormat = songFormat(song.path, song.source);
      const type = inlineLeadsheetTypeForSongFormat(detectedFormat);
      const parsedMeta = metadata(
        parseSongOrEmpty(song.path, song.source, type).song,
      );
      entry = {
        id,
        leadsheet: { type, content: song.source },
        ...(song.title || parsedMeta.title
          ? { title: song.title || parsedMeta.title }
          : {}),
        ...(song.artist || parsedMeta.artist
          ? { artist: song.artist || parsedMeta.artist }
          : {}),
      };
      showCurrentSessionToast({ message: m.localSongInlined() });
    } else {
      entry = sessionPlanEntryFromSource(
        {
          id,
          library: song.library,
          path: song.path,
          commit: song.commit,
        },
        song.source,
      );
    }
    if (makeCurrentNow) makeCurrentAfterPlanEditEntryId = entry.id;
    setPlan([...snapshot.plan, entry]);
  }

  function planRowActions(entry: SessionPlanEntry) {
    return sessionPlanRowActions(entry, liveEntry?.id, sessionRights);
  }

  function removePlanEntry(id: string) {
    if (sessionEnded || !canEditPlan) return;
    const plan = snapshot.plan.filter((entry) => entry.id !== id);
    setPlan(plan);
  }

  function movePlanEntry(id: string, toIndex: number) {
    if (sessionEnded || !canEditPlan) return;
    const plan = moveToIndex(snapshot.plan, id, toIndex);
    if (plan !== snapshot.plan) setPlan(plan);
  }

  async function editPlanOptions(id: string) {
    const entry = snapshot.plan.find((item) => item.id === id);
    if (!entry) return;
    await loadSessionSong(entry);
    const currentEntry = snapshot.plan.find((item) => item.id === entry.id);
    if (!currentEntry) return;
    keyCapoEntry = currentEntry;
  }

  function savePlanOptions(values: {
    key: string | undefined;
    capo: number | undefined;
    comment: string | undefined;
  }) {
    const openedEntry = keyCapoEntry;
    if (!openedEntry || !canEditPlan) return;
    const entryId = openedEntry.id;
    const plan = snapshot.plan.map((entry) => {
      if (entry.id !== entryId) return entry;
      const merged = mergePlanKeyCapoDraft(
        entry,
        { key: openedEntry.key ?? "", capo: openedEntry.capo },
        { key: values.key ?? "", capo: values.capo },
      );
      const next = { ...merged };
      if (values.comment) next.comment = values.comment;
      else delete next.comment;
      return next;
    });
    setPlan(plan);
    keyCapoEntry = undefined;
  }

  async function convertToInline(id: string) {
    const entry = snapshot.plan.find((item) => item.id === id);
    if (!entry || !isLibraryPlanEntry(entry) || !canEditPlan || sessionEnded)
      return;
    try {
      const inline = await buildInlineSessionEntry(
        id,
        { library: entry.library, path: entry.path, title: entry.title },
        (library, path) => loadPinnedSongSource(library, path, entry.commit),
      );
      songContents.delete(id);
      setPlan(
        snapshot.plan.map((item) =>
          item.id === id
            ? {
                ...inline,
                ...(item.key ? { key: item.key } : {}),
                ...(item.capo !== undefined ? { capo: item.capo } : {}),
                ...(item.comment ? { comment: item.comment } : {}),
              }
            : item,
        ),
      );
    } catch (cause) {
      console.error("Could not convert the entry to an inline song", cause);
      message = m.error();
    }
  }

  function editInlineEntry(id: string) {
    void goto(
      resolve("/session/[room]/edit/[entry]", { room: routeRoom, entry: id }),
    );
  }

  function editActiveSong() {
    if (!activeEntry) return;
    if (isInlinePlanEntry(activeEntry)) {
      if (canEditPlan && !sessionEnded) editInlineEntry(activeEntry.id);
      return;
    }
    if (!isLibraryPlanEntry(activeEntry) || !canEditSong) return;
    void goto(
      resolve("/lib/[library]/edit/[...path]", {
        library: activeEntry.library,
        path: activeEntry.path,
      }),
    );
  }

  function saveInlinePlanEntry(
    targetId: string,
    values: { title: string | undefined; leadsheet: InlineLeadsheet },
  ) {
    if (!canEditPlan || sessionEnded) return;
    const parsed = parseSongOrEmpty(
      "",
      values.leadsheet.content,
      values.leadsheet.type,
    );
    const derivedMeta = metadata(parsed.song);
    const title = values.title || derivedMeta.title;
    if (targetId === NEW_ENTRY) {
      const id =
        globalThis.crypto?.randomUUID?.() ??
        `inline-${Date.now().toString(36)}`;
      const entry: SessionPlanEntry = {
        id,
        leadsheet: values.leadsheet,
        ...(title ? { title } : {}),
        ...(derivedMeta.artist ? { artist: derivedMeta.artist } : {}),
      };
      setPlan([...snapshot.plan, entry]);
      return;
    }
    const plan = snapshot.plan.map((entry) => {
      if (entry.id !== targetId) return entry;
      const next: SessionPlanEntry = {
        ...entry,
        leadsheet: values.leadsheet,
      };
      if (title) next.title = title;
      else delete next.title;
      if (derivedMeta.artist) next.artist = derivedMeta.artist;
      return next;
    });
    songContents.delete(targetId);
    setPlan(plan);
  }

  function clearSessionContent() {
    songContents.clear();
  }

  async function endSession() {
    if (sessionEnded || !canManageRights) return;
    const confirmed = await confirmAction({
      title: m.endSession(),
      message: m.confirmEndSession(),
      confirmLabel: m.endSession(),
    });
    if (!confirmed || sessionEnded) return;
    if (isLocalSession) {
      endLocalSession(activeRoom);
      localChannel?.send({ type: "ended", room: activeRoom });
      sessionEnded = true;
      snapshot = { plan: [], state: null };
      viewedEntryId = "";
      clearSessionSnapshot(activeRoom, localStorage);
      clearCurrentSession(activeRoom);
      clearSessionContent();
      return;
    }
    try {
      client?.send({ type: "end", room: activeRoom });
    } catch {
      message = m.disconnected();
    }
  }

  function openProjector() {
    if (sessionEnded) return;
    const base = appBaseUrl();
    void openProjectorWindow(appLink(base, "/projector", { room: activeRoom }));
  }

  function applySettingsFromStorage() {
    settingsOpen = localStorage.getItem("musicociel.settingsOpen") === "true";
    displayMode = songDisplayModeFromStorage(
      localStorage.getItem("musicociel.songMode"),
    );
    chordNames = storedChordNameStyle();
    const savedFontSize = localStorage.getItem("musicociel.fontSize");
    fontSize = songFontSizeFromStorage(
      savedFontSize,
      defaultSongFontSize(window.innerWidth),
    );
    scoreZoom = scoreZoomFromStorage(
      localStorage.getItem("musicociel.scoreZoom"),
    );
  }

  function handleKeyboard(event: KeyboardEvent) {
    if (
      onSubRoute ||
      sessionEnded ||
      globalSearchOpen ||
      hasKeyboardModifiers(event) ||
      hasOpenKeyboardOverlay()
    )
      return;
    if (
      shouldIgnoreSessionShortcut(
        event.target as {
          tagName?: string;
          isContentEditable?: boolean;
          role?: string | null;
          closest?: (selector: string) => unknown;
        } | null,
        event.key,
      )
    )
      return;
    if (event.key === "ArrowUp") {
      if (browseSong(-1)) event.preventDefault();
      return;
    }
    if (event.key === "ArrowDown") {
      if (browseSong(1)) event.preventDefault();
      return;
    }
    if (event.key === "ArrowLeft") {
      if (songPage > 0) {
        event.preventDefault();
        changeSessionPage(-1);
      }
      return;
    }
    if (event.key === "ArrowRight") {
      if (songPage < songPageCount - 1) {
        event.preventDefault();
        changeSessionPage(1);
      }
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      const targetPage = event.key === "Home" ? 0 : songPageCount - 1;
      if (targetPage !== songPage) {
        event.preventDefault();
        changeSessionPage(targetPage - songPage);
      }
      return;
    }
    if (
      event.key === "Enter" &&
      canSetSong &&
      activeEntry &&
      activeEntry.id !== liveEntry?.id
    ) {
      event.preventDefault();
      makeCurrent();
      return;
    }
    if (
      !following &&
      liveEntry &&
      (event.key === "PageUp" || event.key === "PageDown")
    ) {
      event.preventDefault();
      syncToLive();
      return;
    }
    const pageDirection = pageDirectionFromKeyboardEvent(event);
    if (pageDirection === undefined) return;
    if (canSetSlide && isViewingLive) {
      event.preventDefault();
      if (advanceScorePosition(pageDirection)) return;
      const livePages =
        visibleSection === undefined
          ? []
          : (sectionPages[visibleSection] ?? []);
      const currentPageIndex = livePages.indexOf(songPage);
      const targetPage = livePages[currentPageIndex + pageDirection];
      if (currentPageIndex >= 0 && targetPage !== undefined) {
        songPage = targetPage;
        return;
      }
      if (visibleSection === undefined) return;
      const targetSection = visibleSection + pageDirection;
      if (sectionList[targetSection]) {
        changeSlide(pageDirection);
        return;
      }
      if (canSetSong) void makeAdjacentSongCurrent(pageDirection);
      return;
    }
    if (browseSong(pageDirection)) event.preventDefault();
  }

  setContext<InlineEditing>(INLINE_EDITING, {
    get ready() {
      return (
        sessionEnded ||
        accessRevoked ||
        (sessionRights.length > 0 && (connected || snapshot.plan.length > 0))
      );
    },
    get canEdit() {
      return canEditPlan && !sessionEnded && !accessRevoked;
    },
    entry: (id) => snapshot.plan.find((entry) => entry.id === id),
    save: saveInlinePlanEntry,
  });

  setContext<SessionManage>(SESSION_MANAGE, {
    get room() {
      return routeRoom;
    },
    get ready() {
      return sessionEnded || accessRevoked || sessionRights.length > 0;
    },
    get ended() {
      return sessionEnded;
    },
    get rights() {
      return sessionRights;
    },
    get scope() {
      return sessionScope;
    },
    get participants() {
      return participants;
    },
    get currentDeviceId() {
      return currentDeviceId;
    },
    get canShare() {
      return canShare;
    },
    get canListParticipants() {
      return canListParticipants;
    },
    get canManageRights() {
      return canManageRights;
    },
    get message() {
      return message;
    },
    get serverUrls() {
      return serverUrls;
    },
    get selectedServerUrl() {
      return selectedServerUrl;
    },
    get peopleRevision() {
      return peopleRevision;
    },
    get linksRevision() {
      return linksRevision;
    },
    selectServerUrl: (url) => (selectedServerUrl = url),
  });

  onMount(() => {
    applySettingsFromStorage();
    let disposed = false;
    let unsubscribe = () => {};
    let unsubscribeConnection = () => {};
    let started = false;
    const retryConnection = () => client?.retryNow();
    const retryWhenVisible = () => {
      if (document.visibilityState === "visible") client?.retryNow();
    };
    void loadServerUrls();
    window.addEventListener("keydown", handleKeyboard);
    window.addEventListener("online", retryConnection);
    document.addEventListener("visibilitychange", retryWhenVisible);

    void (async () => {
      const uiConfig = await loadUiConfig();
      if (isLocalSessionId(routeRoom)) {
        if (!uiConfig.features.localSessions) {
          sessionsEnabled = false;
          await goto(resolve("/"));
          return;
        }
        void refreshApiConfig().catch(() => undefined);
        await localRepositories.init().catch(() => undefined);
        let persisted: ReturnType<typeof getLocalSession>;
        if (routeRoom === "local:new") {
          const query = appLinkParams(page.url.hash);
          const libraryName = query.get("library");
          const setlistPath = query.get("setlist");
          let plan: SessionPlanEntry[] = [];
          if (libraryName && setlistPath) {
            try {
              let head = LOCAL_SONG_COMMIT;
              if (!isLocalLibraryId(libraryName)) {
                try {
                  libraries = await getLibraries();
                } catch {
                  // Offline or static: fall back to cached publication head.
                }
                head =
                  libraries.find((item) => item.name === libraryName)?.head ??
                  (await storeFor(libraryName).getMeta("head")) ??
                  LOCAL_SONG_COMMIT;
              }
              plan = await planFromSetlist(libraryName, setlistPath, head, {
                remote: false,
                loadSource: loadPinnedSongSource,
                getHead: libraryHead,
              });
            } catch (cause) {
              console.error("Could not load setlist for local session", cause);
              message = m.errorDetails({
                message: cause instanceof Error ? cause.message : String(cause),
              });
            }
          }
          persisted = createLocalSession({
            title: appLinkParams(page.url.hash).get("title") ?? "",
            plan,
            state: plan[0]
              ? { entry: plan[0].id, slide: { entry: plan[0].id, section: 0 } }
              : {},
            songTexts: { ...localSongTexts },
          });
        } else {
          persisted = getLocalSession(routeRoom);
        }
        if (!persisted) {
          activeRoom = routeRoom;
          sessionEnded = true;
          connected = false;
          clearCurrentSession(routeRoom);
          return;
        }
        activeRoom = persisted.id;
        if (routeRoom === "local:new") {
          const nextUrl = resolve("/session/[room]", { room: persisted.id });
          await goto(nextUrl, { replaceState: true });
        }
        sessionRights = ["host"];
        connected = true;
        planVersion = persisted.planVersion;
        localSongTexts = { ...persisted.songTexts };
        snapshot = { plan: persisted.plan, state: persisted.state };
        setCurrentSession({
          room: persisted.id,
          name:
            persisted.title ||
            m.sessionAt({ date: formatDateTime(persisted.createdAt) }),
          rights: [...LOCAL_SESSION_RIGHTS],
        });
        if (appLinkParams(page.url.hash).get("follow") === "1")
          following = true;
        restoreViewedEntry(activeRoom);
        reconcileViewedEntry();
        await loadSessionSong();

        localChannel = openLocalSessionChannel(activeRoom);
        unsubscribeLocal = localChannel.subscribe((msg) => {
          if (msg.type === "ended" && msg.room === activeRoom) {
            sessionEnded = true;
            snapshot = { plan: [], state: null };
            viewedEntryId = "";
            clearCurrentSession(activeRoom);
            clearSessionContent();
            return;
          }
          if (msg.type === "update" && msg.session.id === activeRoom) {
            planVersion = msg.session.planVersion;
            localSongTexts = { ...localSongTexts, ...msg.session.songTexts };
            snapshot = { plan: msg.session.plan, state: msg.session.state };
            reconcileViewedEntry();
            void loadSessionSong();
          }
        });
        return;
      }
      if (uiConfig.features.sessions === false) {
        sessionsEnabled = false;
        await goto(resolve("/"));
        return;
      }
      if (routeRoom !== "new") {
        activeRoom = routeRoom;
        mirrorChannel = openRemoteOfflineMirrorChannel(routeRoom);
        snapshot = loadSessionSnapshot(routeRoom);
        const savedVersion = Number(
          localStorage.getItem(`musicociel.sessionVersion.${routeRoom}`),
        );
        planVersion =
          Number.isSafeInteger(savedVersion) && savedVersion >= 0
            ? savedVersion
            : 0;
        restoreViewedEntry(routeRoom);
        reconcileViewedEntry();
        await loadSessionSong();
      }
      if (disposed) return;
      currentDeviceId = "";
      deviceName =
        localStorage.getItem("musicociel.deviceName") ?? defaultGuestName();
      const socketUrl = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`;
      client = new LiveClient({
        url: socketUrl,
        WebSocket: WebSocket as unknown as SocketConstructor,
      });
      unsubscribe = client.subscribe(applyMessage);
      unsubscribeConnection = client.connected.subscribe((value) => {
        connected = value;
        if (value) {
          connectivityState.server = "online";
          preloadPlanIfNeeded(true);
        } else {
          pendingPlanEditSent = false;
          persistSnapshot();
          void checkServerReachability();
        }
        if (value && !started) {
          started = true;
          void startOrJoin().catch((cause: unknown) => {
            console.error("Could not start or join session", cause);
            message = m.errorDetails({
              message: cause instanceof Error ? cause.message : String(cause),
            });
          });
        }
      });
    })().catch((cause: unknown) => {
      if (disposed) return;
      console.error("Could not initialize session device", cause);
      message = m.errorDetails({
        message: cause instanceof Error ? cause.message : String(cause),
      });
    });

    return () => {
      disposed = true;
      window.removeEventListener("online", retryConnection);
      document.removeEventListener("visibilitychange", retryWhenVisible);
      unsubscribe();
      unsubscribeConnection();
      unsubscribeLocal();
      localChannel?.close();
      mirrorChannel?.close();
      client?.close();
      for (const store of stores.values()) void store.close();
      window.removeEventListener("keydown", handleKeyboard);
    };
  });

  $effect(() => {
    if (activeEntry) void loadSessionSong(activeEntry);
  });

  $effect(() => {
    if (liveEntry) void loadSessionSong(liveEntry);
  });

  $effect(() => {
    if (isProjector || !currentSong || !following) return;
    if (!isViewingLive || visibleSection === undefined) return;
    const livePages = sectionPages[visibleSection] ?? [];
    if (livePages.length > 0) {
      if (!livePages.includes(songPage)) songPage = livePages[0]!;
      return;
    }
    const livePage = itemPages[visibleSection];
    if (livePage !== undefined && songPage !== livePage) songPage = livePage;
  });

  $effect(() => {
    const entryId = activeEntry?.id ?? "";
    if (entryId === pagedEntryId) return;
    pagedEntryId = entryId;
    const songKey = activeEntry ? sessionSongSourceKey(activeEntry) : "";
    if (songKey !== pagedSongKey) {
      pagedSongKey = songKey;
      songPage = 0;
      songPageCount = 1;
      itemPages = [];
      sectionPages = [];
      scoreSystems = [];
      return;
    }
    if (following && isViewingLive && visibleSection !== undefined) {
      const livePages = sectionPages[visibleSection] ?? [];
      if (livePages.length > 0) {
        if (!livePages.includes(songPage)) songPage = livePages[0]!;
      } else {
        const livePage = itemPages[visibleSection];
        if (livePage !== undefined) songPage = livePage;
      }
    }
  });
</script>

<svelte:head>
  <title>{m.session()} · {m.appName()}</title>
</svelte:head>

{#if onSubRoute}
  {@render children()}
{:else if accessRevoked}
  <main
    class="flex min-h-screen flex-col items-center justify-center gap-4 bg-neutral-50 px-6 text-center text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
  >
    <h1 class="text-xl font-semibold">{m.sessionAccessDenied()}</h1>
    <a
      class="font-semibold text-brand-700 underline dark:text-brand-300"
      href={resolve("/")}
    >
      {m.goHome()}
    </a>
  </main>
{:else if isProjector}
  <div class="projector-screen">
    <ProjectorExitControl />
    <span
      class={`fixed right-3 top-3 z-10 h-2 w-2 rounded-full ${
        connected ? "bg-emerald-500" : "bg-red-500"
      }`}
      role="status"
      aria-label={connected ? m.connected() : m.disconnected()}
    ></span>
    {#if liveEntry && currentSong}
      <SongText
        song={currentSong}
        maxLines={sessionMaxSlideLines(snapshot.state)}
        onlySection={visibleSection}
        showChords={false}
        showCommentSections
        semitones={transpose}
        {capo}
        fontSize={Math.max(fontSize, 54)}
        autoFit
      />
    {/if}
  </div>
{:else}
  <div
    class="flex h-full min-h-0 flex-col overflow-hidden bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
  >
    <a class="skip-link" href="#session-song">{m.skipToContent()}</a>
    <PageHeader
      class="song-topbar session-topbar gap-2 px-3"
      data-connected={connected}
      start={{
        sessionPage: true,
        following,
        ended: sessionEnded,
        onSync: syncToLive,
      }}
    >
      <SongHeaderIdentity
        title={currentSongTitle}
        song={currentSong}
        artist={activeEntry?.artist ?? currentMetadata?.artist}
        songKey={displayedSongKey}
        {capo}
        inlineSong={Boolean(activeEntry && isInlinePlanEntry(activeEntry))}
        onOpenMetadata={openSongMetadataDrawer}
      />
      <div
        class="flex h-10 w-10 shrink-0 items-center justify-center"
        role={!connected ? "status" : undefined}
        aria-label={!connected ? m.reconnecting() : undefined}
      >
        {#if !connected}
          <IconButton
            icon={RefreshCw}
            label={m.retryNow()}
            class="h-8 min-h-8 w-8 min-w-8"
            onclick={() => client?.retryNow()}
          />
        {/if}
      </div>
      <IconButton
        icon={Settings2}
        label={m.displaySettings()}
        class="session-topbar-settings"
        expanded={settingsOpen}
        controls="session-settings"
        onclick={toggleSettings}
      />
      <MoreMenu
        onEdit={canEditActiveSong ? editActiveSong : undefined}
        onDisplaySettings={toggleSettings}
        displaySettingsOpen={settingsOpen}
      />
    </PageHeader>

    <GlobalSearch
      showTrigger={false}
      bind:open={globalSearchOpen}
      canAddToPlan={canEditPlan && !sessionEnded}
      {canSetSong}
      plan={snapshot.plan}
      liveEntryId={liveEntry?.id}
      rights={sessionEnded ? [] : sessionRights}
      makeCurrentDisabled={!connected}
      onAddToPlan={(song) => addSearchSongToPlan(song)}
      onAddAndMakeCurrent={(song) => addSearchSongToPlan(song, true)}
      onMakeCurrent={(_song, entryId) => makeCurrent(entryId)}
      onOpenSong={() => stopFollowing()}
    />

    {#if settingsOpen}
      <section
        class="z-10 flex shrink-0 flex-col gap-2 border-b border-neutral-200 bg-white px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900 md:px-4"
        id="session-settings"
      >
        <div class="flex items-start gap-2">
          <div class="min-w-0 flex-1">
            <SongControls
              mode={displayMode}
              {chordNames}
              sourceKey={sessionDefaultKey}
              semitones={transpose}
              {capo}
              defaultCapo={sessionDefaultCapo}
              {fontSize}
              {scoreZoom}
              scoreOnly={isScoreOnlySong(currentSong)}
              keyResetLabel={m.resetSessionKey()}
              capoResetLabel={m.resetSessionCapo()}
              onModeChange={changeMode}
              onChordNamesChange={changeChordNames}
              onTransposeChange={changeTranspose}
              onTransposeReset={resetTranspose}
              onCapoChange={changeCapo}
              onCapoReset={resetCapo}
              onFontSizeChange={changeFontSize}
              onScoreZoomChange={changeScoreZoom}
            />
          </div>
          <IconButton
            icon={X}
            label={m.hideDisplaySettings()}
            class="h-8 min-h-8 w-8 min-w-8 shrink-0"
            onclick={toggleSettings}
          />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <StepperControl
            label={m.linesPerSlide()}
            value={sessionMaxSlideLines(snapshot.state)}
            min={0}
            max={50}
            prefix={m.linesPerSlide()}
            resetVisible={sessionMaxSlideLines(snapshot.state) !==
              DEFAULT_MAX_SLIDE_LINES}
            resetLabel={m.resetLinesPerSlide()}
            disabled={!canEditPlan || sessionEnded}
            onChange={(value) => patchState({ maxSlideLines: value })}
            onReset={() =>
              patchState({ maxSlideLines: DEFAULT_MAX_SLIDE_LINES })}
          >
            <output
              aria-label={m.linesPerSlide()}
              class="min-w-8 px-1 text-center text-sm font-semibold tabular-nums text-neutral-800 dark:text-neutral-100"
              aria-live="polite"
            >
              {sessionMaxSlideLines(snapshot.state) === 0
                ? m.off()
                : sessionMaxSlideLines(snapshot.state)}
            </output>
          </StepperControl>
          {#if canManageRights && !sessionEnded && sessionScope}
            <!-- Canonical /auth pages are server routes outside the SvelteKit router. -->
            <!-- eslint-disable svelte/no-navigation-without-resolve -->
            <a
              class="inline-flex min-h-10 items-center justify-center rounded-lg border border-neutral-200 px-3 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
              href={`/auth/access/${encodeURIComponent(sessionScope)}`}
            >
              {m.manageAccess()}
            </a>
            <!-- eslint-enable svelte/no-navigation-without-resolve -->
          {/if}
        </div>
      </section>
    {/if}

    <main
      class="session-song relative min-h-0 flex-1 overflow-hidden"
      id="session-song"
      tabindex="-1"
      data-viewed-entry={activeEntry?.id ?? ""}
      data-live-entry={liveEntry?.id ?? ""}
      aria-busy={Boolean(
        preloadTotal && preloadCompleted < preloadTotal && !preloadFailed,
      )}
    >
      {#if sessionEnded}
        <div
          class="pointer-events-auto absolute left-3 right-3 top-2 z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 shadow-sm dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100 md:left-4 md:right-4"
          role="status"
        >
          <span>{m.sessionEndedReadOnly()}</span>
          <a class="font-semibold underline" href={resolve("/")}>
            {m.goHome()}
          </a>
        </div>
      {/if}
      <StatusOverlay
        loadingText={m.loading()}
        error={!sessionPanelOpen ? message : ""}
        status={preloadTotal &&
        (preloadCompleted < preloadTotal || preloadFailed)
          ? preloadFailed
            ? m.offlineSaved()
            : `${m.preload()} · ${preloadCompleted}/${preloadTotal}`
          : ""}
      />
      {#key activeEntry?.id ?? ""}
        <div
          class={{
            "h-full min-h-0": true,
            "session-song-enter-up":
              browseAnimation?.entryId === activeEntry?.id &&
              browseAnimation?.direction === 1,
            "session-song-enter-down":
              browseAnimation?.entryId === activeEntry?.id &&
              browseAnimation?.direction === -1,
          }}
        >
          {#if activeEntry && currentSong}
            <SongText
              song={currentSong}
              maxLines={sessionMaxSlideLines(snapshot.state)}
              activeSection={visibleSection}
              onSelectSection={!sessionEnded ? selectSection : undefined}
              scorePosition={effectiveLiveScorePosition}
              followScorePosition={following && isViewingLive}
              onSelectScorePosition={!sessionEnded &&
              canSetSlide &&
              isViewingLive
                ? selectScorePosition
                : undefined}
              onVerticalSwipe={(direction) => browseSong(direction)}
              showPager={false}
              sourceKey={currentMetadata?.key}
              targetKey={sessionDefaultKey}
              showChords={displayMode !== "lyrics"}
              showScore={displayMode === "score"}
              semitones={transpose}
              {capo}
              displayNotation={notationForChordNameStyle(chordNames)}
              {fontSize}
              {scoreZoom}
              paged
              bind:page={songPage}
              onPageCount={handleSessionPageCount}
              onPageChange={handleSessionPageChange}
              bind:itemPages
              bind:sectionPages
              bind:scoreSystems
            />
          {:else}
            <div class="grid h-full place-items-center px-4">
              <p class="text-sm text-neutral-500 dark:text-neutral-400">
                {activeEntry ? m.loading() : m.noPlan()}
              </p>
            </div>
          {/if}
        </div>
      {/key}
    </main>

    <nav
      class="flex h-14 shrink-0 items-center gap-0 border-t border-neutral-200 bg-white px-1 pb-[env(safe-area-inset-bottom)] dark:border-neutral-800 dark:bg-neutral-900 sm:justify-center sm:gap-2 sm:px-2"
      aria-label={m.session()}
    >
      <IconButton
        icon={ChevronUp}
        label={m.previousSong()}
        class="max-sm:min-h-9 max-sm:min-w-9"
        disabled={sessionEnded ||
          !activeEntry ||
          nextSessionEntryId(snapshot.plan, activeEntry.id, -1) === undefined}
        onclick={() => browseSong(-1)}
      />
      <span
        class="shrink-0 px-0.5 text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400"
        aria-hidden="true"
      >
        {songPosition}/{snapshot.plan.length}
      </span>
      <IconButton
        icon={ChevronDown}
        label={m.nextSong()}
        class="max-sm:min-h-9 max-sm:min-w-9"
        disabled={sessionEnded ||
          !activeEntry ||
          nextSessionEntryId(snapshot.plan, activeEntry.id, 1) === undefined}
        onclick={() => browseSong(1)}
      />
      <IconButton
        icon={ChevronLeft}
        label={m.previousPage()}
        class="max-sm:min-h-9 max-sm:min-w-9"
        disabled={sessionEnded || songPage <= 0}
        onclick={() => changeSessionPage(-1)}
      />
      <span
        class="shrink-0 px-0.5 text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400"
        aria-hidden="true"
      >
        {songPage + 1}/{songPageCount}
      </span>
      <IconButton
        icon={ChevronRight}
        label={m.nextPage()}
        class="max-sm:min-h-9 max-sm:min-w-9"
        disabled={sessionEnded || songPage >= songPageCount - 1}
        onclick={() => changeSessionPage(1)}
      />
      <button
        class="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg px-1 text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-neutral-800 sm:gap-2 sm:px-2"
        aria-expanded={sessionPanelOpen}
        aria-controls="session-panel"
        aria-label={`${currentSongTitle} · ${songPosition}/${snapshot.plan.length}`}
        title={m.sessionPanel()}
        disabled={sessionEnded}
        onclick={toggleSessionPanel}
      >
        <ListMusic
          size={16}
          class="shrink-0 text-brand-700 dark:text-brand-300"
          aria-hidden="true"
        />
        {#if !isViewingLive && liveEntry}
          <span class="min-w-0 truncate text-[11px] leading-tight">
            {liveSongTitle}
          </span>
        {/if}
      </button>
    </nav>

    <SessionSongsDrawer
      open={sessionPanelOpen}
      onClose={() => (sessionPanelOpen = false)}
      {message}
      items={planListItems}
      {chordNames}
      canEdit={canEditPlan && !sessionEnded}
      ended={sessionEnded}
      onSelect={(id) => {
        viewEntry(id);
        sessionPanelOpen = false;
      }}
      onMakeCurrent={(id) => makeCurrent(id)}
      onEditOptions={(id) => void editPlanOptions(id)}
      onEditInline={editInlineEntry}
      onConvertToInline={(id) => void convertToInline(id)}
      onMove={movePlanEntry}
      onRemove={(id) => removePlanEntry(id)}
      onAddSong={() => (globalSearchOpen = true)}
      onAddInlineSong={() => editInlineEntry(NEW_ENTRY)}
      onOpenProjector={openProjector}
      onSaveAsSetlist={snapshot.plan.length > 0
        ? () => void saveAsSetlist?.open()
        : undefined}
      onManage={(canShare || canListParticipants) && !sessionEnded
        ? () =>
            void goto(resolve("/session/[room]/manage", { room: routeRoom }))
        : undefined}
      accessHref={canManageRights && !sessionEnded && sessionScope
        ? `/auth/access/${encodeURIComponent(sessionScope)}`
        : undefined}
      onEndSession={canManageRights && !sessionEnded ? endSession : undefined}
    />
    <SongMetadataDrawer
      open={metadataOpen && Boolean(activeEntry)}
      title={currentSongTitle}
      text={viewedContent?.text}
      path={activeSongPath}
      library={activeSongLibrary}
      format={activeInlineLeadsheet?.type}
      inlineSong={Boolean(activeInlineLeadsheet)}
      onClose={closeSongMetadataDrawer}
    />
    <EntryOptionsDrawer
      open={Boolean(keyCapoEntry)}
      entryTitle={keyCapoEntry ? sessionEntryTitle(keyCapoEntry) : undefined}
      sourceKey={keyCapoMetadata?.key}
      sourceCapo={keyCapoMetadata?.capo}
      initialKey={keyCapoEntry?.key}
      initialCapo={keyCapoEntry?.capo}
      initialComment={keyCapoEntry?.comment}
      {chordNames}
      onClose={() => (keyCapoEntry = undefined)}
      onSave={savePlanOptions}
    />
    <SaveAsSetlistDrawer
      bind:this={saveAsSetlist}
      plan={snapshot.plan}
      {apiConfig}
      onError={() => (message = m.error())}
    />
  </div>
{/if}

{#if joinNamePromptOpen}
  <JoinNamePrompt
    bind:name={pseudoDraft}
    onDone={(save) => void finishJoinNamePrompt(save)}
  />
{/if}

<style>
  .session-song-enter-up {
    animation: session-song-enter-up 150ms ease-out both;
  }

  .session-song-enter-down {
    animation: session-song-enter-down 150ms ease-out both;
  }

  @keyframes session-song-enter-up {
    from {
      opacity: 0.75;
      transform: translateY(14px);
    }

    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @keyframes session-song-enter-down {
    from {
      opacity: 0.75;
      transform: translateY(-14px);
    }

    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .session-song-enter-up,
    .session-song-enter-down {
      animation: none;
    }
  }
</style>
