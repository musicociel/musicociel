<script lang="ts">
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { SvelteMap } from "svelte/reactivity";
  import { onMount } from "svelte";
  import {
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    CirclePlay,
    ListMusic,
    Monitor,
    MoreHorizontal,
    MoveDown,
    MoveUp,
    RefreshCw,
    Search,
    Settings2,
    Trash2,
    X,
  } from "@lucide/svelte";
  import { headerComments, metadata, sections } from "@musicociel/chordpro";
  import { parseSong, parseSongOrEmpty } from "../../../../core/index.js";
  import { parseSetlist, resolveReference } from "@musicociel/format";
  import { BroadcastLiveChannel, LiveClient } from "@musicociel/live/client";
  import type { SocketConstructor } from "@musicociel/live/client";
  import type { LiveParticipant } from "@musicociel/live";
  import { isLocalLibraryId, localRepositories } from "#lib/local-repositories";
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
    sessionMaxSlideLines,
  } from "../../../../protocol/index.js";
  import type {
    SessionPlanEntry,
    SessionState,
  } from "../../../../protocol/index.js";
  import {
    authHeaders,
    appBaseUrl,
    appLink,
    appLinkParams,
    browserFetch,
    deviceIdentity,
    defaultGuestName,
    ensureDevice,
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
  import { labelValue } from "#lib/label-value";
  import * as m from "#lib/paraglide/messages.js";
  import { formatDateTime } from "#lib/format-date";
  import {
    isLoopbackHostname,
    onlyLoopbackServerUrls,
    usableServerUrls,
  } from "#lib/session-links";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    currentSessionRecordAfterJoin,
    clearCurrentSession,
    getCurrentSession,
    LOCAL_SESSION_RIGHTS,
    readCurrentSession,
    refreshCurrentSessionRecord,
    setCurrentSession,
    type CurrentSessionRecord,
  } from "#lib/current-session";
  import {
    chordNameStyleFromStorage,
    clampKeyTranspose,
    compatibleKeyOptions,
    defaultSongFontSize,
    effectiveSourceKey,
    displayedSongKey as displayedKeyForChords,
    keyTransposeOptions,
    keyTransposition,
    notationForChordNameStyle,
    songFontSizeFromStorage,
    type ChordNameStyle,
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
    shouldIgnoreSessionShortcut,
    viewedEntryAfterLiveChange,
  } from "#lib/session-state";
  import type { GlobalSearchSong } from "#lib/global-search";
  import type {
    PendingSessionPlanEdit,
    SessionEntryViewSettings,
  } from "#lib/session-state";
  import { BrowserPublicationStore } from "#lib/storage";
  import { dismissDialogOnEscape } from "#lib/ui/dialog-escape.js";
  import AccessLinks from "#lib/ui/AccessLinks.svelte";
  import SessionDisplays from "#lib/ui/SessionDisplays.svelte";
  import CapoControl from "#lib/CapoControl.svelte";
  import KeyTransposeControl from "#lib/KeyTransposeControl.svelte";
  import SessionPeople from "#lib/ui/SessionPeople.svelte";
  import ProjectorExitControl from "#lib/ui/ProjectorExitControl.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import SongControls from "#lib/SongControls.svelte";
  import SongText from "#lib/SongText.svelte";
  import StepperControl from "#lib/ui/StepperControl.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import HeaderStart from "#lib/HeaderStart.svelte";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Drawer from "#lib/ui/Drawer.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import StatusOverlay from "#lib/ui/StatusOverlay.svelte";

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
  let sessionPanelOpen = $state(false);
  let globalSearchOpen = $state(false);
  let sessionPanelTab = $state<"songs" | "people" | "share">("songs");
  let keyCapoEntry: SessionPlanEntry | undefined = $state();
  let keyDraft = $state("");
  let capoDraft = $state<number | undefined>();
  let transpose = $state(0);
  let capo = $state(0);
  let showChords = $state(true);
  let chordNames = $state<ChordNameStyle>("source");
  let fontSize = $state(20);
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
  const planKeyOptions = $derived.by(() => {
    const song = keyCapoEntry
      ? songContents.get(keyCapoEntry.id)?.song
      : undefined;
    return compatibleKeyOptions(song ? metadata(song).key : undefined);
  });
  const keyCapoMetadata = $derived.by(() => {
    const song = keyCapoEntry
      ? songContents.get(keyCapoEntry.id)?.song
      : undefined;
    return song ? metadata(song) : undefined;
  });
  const planKeyValue = $derived.by(() => {
    if (!keyDraft || !keyCapoMetadata?.key) return undefined;
    const transposition = keyTransposition(keyCapoMetadata.key, keyDraft);
    return transposition > 6 ? transposition - 12 : transposition;
  });
  const planDefaultCapo = $derived(
    capoFromInput(String(keyCapoMetadata?.capo ?? 0)) ?? 0,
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
  const currentHeaderComments = $derived(
    currentSong ? headerComments(currentSong).join(" · ") : "",
  );
  const displayedSongKey = $derived(
    displayedKeyForChords(
      currentMetadata?.key,
      activeEntry?.key,
      transpose,
      capo,
      notationForChordNameStyle(chordNames),
    ),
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
      (apiConfig?.superuser ||
        apiConfig?.rights.server.includes("edit") ||
        hasLibraryRight(
          apiConfig?.rights.libraries,
          activeEntry.library,
          "edit",
        )),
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
  const showLanAddressSelector = $derived(
    isLoopbackHostname(location.hostname) && serverUrls.length > 1,
  );
  const showLoopbackServerHint = $derived(onlyLoopbackServerUrls(serverUrls));
  const sessionScope = $derived(activeRoom ? `session:${activeRoom}` : "");

  function toggleSettings() {
    settingsOpen = !settingsOpen;
    if (settingsOpen) sessionPanelOpen = false;
    localStorage.setItem("musicociel.settingsOpen", String(settingsOpen));
  }

  function toggleSessionPanel() {
    sessionPanelOpen = !sessionPanelOpen;
    if (sessionPanelOpen) {
      sessionPanelTab = "songs";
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
  }

  function handleSessionPageCount(pageCount: number) {
    songPageCount = Math.max(1, pageCount);
    songPage = Math.max(0, Math.min(songPageCount - 1, songPage));
  }

  function handleSessionPageChange(
    nextPage: number,
    detail: { byUser: boolean },
  ) {
    const livePages =
      visibleSection === undefined ? [] : (sectionPages[visibleSection] ?? []);
    const firstLivePage =
      visibleSection === undefined ? undefined : itemPages[visibleSection];
    const isLivePage =
      livePages.length > 0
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
      await fetch(new URL("ui.yml", location.href), { cache: "no-store" });
      connectivityState.server = "online";
    } catch (cause) {
      connectivityState.server = "offline";
      console.error("Could not check server reachability", cause);
    }
  }

  function selectServerUrl(event: Event) {
    selectedServerUrl = (event.currentTarget as HTMLSelectElement).value;
  }

  async function refreshApiConfig(): Promise<ApiConfig> {
    apiConfig = await loadApiConfig();
    currentDeviceId =
      apiConfig.user?.id ??
      apiConfig.client?.id ??
      deviceIdentity()?.id ??
      currentDeviceId;
    deviceName =
      apiConfig.user?.name ??
      apiConfig.client?.label ??
      deviceIdentity()?.name ??
      deviceName;
    return apiConfig;
  }

  async function loadSessionRights(
    room: string,
  ): Promise<CurrentSessionRecord | false | undefined> {
    if (!sessionsEnabled) return false;
    try {
      const response = await fetch("/api/sessions", {
        headers: authHeaders(),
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
      sessionPanelTab = "songs";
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
    return `${entry.library}\0${entry.path}\0${entry.commit}`;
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

  async function planFromSetlist(
    library: string,
    setlistPath: string,
    head: string,
  ) {
    const setlist = parseSetlist(
      await loadPinnedSongSource(library, setlistPath, head),
    );
    const plan: SessionPlanEntry[] = [];
    for (const entry of setlist.entries) {
      const path = resolveReference(setlistPath, entry.extends);
      const source = await loadPinnedSongSource(library, path, head);
      plan.push(
        sessionPlanEntryFromSource(
          { id: entry.id, library, path, commit: head },
          source,
          {
            title: entry.title,
            key: entry.key,
            capo: entry.capo,
            comment: entry.comment,
          },
        ),
      );
    }
    return plan;
  }

  async function startOrJoin() {
    try {
      await refreshApiConfig();
      const device = await ensureDevice();
      deviceName =
        apiConfig?.user?.name ??
        apiConfig?.client?.label ??
        device?.name ??
        defaultGuestName();
      currentDeviceId =
        apiConfig?.user?.id ?? apiConfig?.client?.id ?? device?.id ?? "";
    } catch (cause) {
      console.error("Could not load device identity", cause);
      message = m.error();
      return;
    }
    if (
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
        const head = libraries.find((item) => item.name === libraryName)?.head;
        if (head) plan = await planFromSetlist(libraryName, setlistPath, head);
      }
      client?.send({ type: "create", plan });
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

  function changeMode(value: boolean) {
    showChords = value;
    localStorage.setItem("musicociel.songMode", value ? "chords" : "lyrics");
  }

  function changeChordNames(value: ChordNameStyle) {
    chordNames = value;
    localStorage.setItem("musicociel.chordNames", value);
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
    const entry = sessionPlanEntryFromSource(
      {
        id:
          globalThis.crypto?.randomUUID?.() ??
          `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        library: song.library,
        path: song.path,
        commit: song.commit,
      },
      song.source,
    );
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

  function movePlanEntry(id: string, offset: number) {
    if (sessionEnded || !canEditPlan) return;
    const plan = [...snapshot.plan];
    const from = plan.findIndex((entry) => entry.id === id);
    const to = Math.max(0, Math.min(plan.length - 1, from + offset));
    const [entry] = plan.splice(from, 1);
    if (entry) plan.splice(to, 0, entry);
    setPlan(plan);
  }

  function planMenuId(index: number) {
    return `plan-actions-${index}`;
  }

  function togglePlanMenu(event: MouseEvent, index: number) {
    const menuId = planMenuId(index);
    const menu = document.getElementById(menuId);
    if (!(menu instanceof HTMLElement)) return;
    if (menu.matches(":popover-open")) {
      menu.hidePopover();
      return;
    }
    for (const openMenu of document.querySelectorAll<HTMLElement>(
      "[popover]:popover-open",
    )) {
      openMenu.hidePopover();
    }
    const trigger = event.currentTarget;
    if (!(trigger instanceof HTMLElement)) return;
    const bounds = trigger.getBoundingClientRect();
    menu.showPopover();
    menu.style.position = "fixed";
    menu.style.margin = "0";
    menu.style.inset = "auto";
    menu.style.right = "auto";
    menu.style.bottom = "auto";
    const menuBounds = menu.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(
        bounds.right - menuBounds.width,
        window.innerWidth - menuBounds.width - 8,
      ),
    );
    let top = bounds.bottom + 4;
    if (
      window.innerHeight - bounds.bottom < menuBounds.height + 8 &&
      bounds.top > menuBounds.height + 8
    ) {
      top = bounds.top - menuBounds.height - 4;
    } else {
      top = Math.min(top, window.innerHeight - menuBounds.height - 8);
    }
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, top)}px`;
  }

  function closePlanMenu(index: number) {
    const menu = document.getElementById(planMenuId(index));
    if (menu instanceof HTMLElement && menu.matches(":popover-open"))
      menu.hidePopover();
  }

  function closeOpenPlanMenuOnOutside(event: Event) {
    const path = event.composedPath();
    for (const menu of document.querySelectorAll<HTMLElement>(
      "[popover]:popover-open",
    )) {
      const trigger = menu.parentElement?.querySelector(
        `[aria-controls="${menu.id}"]`,
      );
      if (path.includes(menu) || (trigger && path.includes(trigger))) continue;
      menu.hidePopover();
    }
  }

  function closeOpenPlanMenuOnEscape(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    const menus = document.querySelectorAll<HTMLElement>(
      ".plan-actions-popover:popover-open",
    );
    const menu = menus.item(menus.length - 1);
    if (!menu) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    menu.hidePopover();
    document
      .querySelector<HTMLElement>(`[aria-controls="${menu.id}"]`)
      ?.focus();
  }

  async function editPlanKeyCapo(entry: SessionPlanEntry, index: number) {
    closePlanMenu(index);
    await loadSessionSong(entry);
    const currentEntry = snapshot.plan.find((item) => item.id === entry.id);
    if (!currentEntry) return;
    keyCapoEntry = currentEntry;
    keyDraft = currentEntry.key ?? "";
    capoDraft = capoFromInput(String(currentEntry.capo ?? ""));
  }

  function changePlanKey(value: number) {
    keyDraft =
      value === 0
        ? ""
        : (keyTransposeOptions(
            keyCapoMetadata?.key,
            notationForChordNameStyle(chordNames),
          ).find((option) => option.value === value)?.key ?? "");
  }

  function savePlanKeyCapo() {
    const openedEntry = keyCapoEntry;
    if (!openedEntry || !canEditPlan) return;
    const entryId = openedEntry.id;
    const plan = snapshot.plan.map((entry) => {
      if (entry.id !== entryId) return entry;
      return mergePlanKeyCapoDraft(
        entry,
        { key: openedEntry.key ?? "", capo: openedEntry.capo },
        { key: keyDraft, capo: capoDraft },
      );
    });
    setPlan(plan);
    keyCapoEntry = undefined;
  }

  function clearSessionContent() {
    songContents.clear();
  }

  function endSession() {
    if (sessionEnded || !canManageRights) return;
    if (!window.confirm(m.confirmEndSession())) return;
    if (isLocalSession) {
      endLocalSession(activeRoom);
      localChannel?.send({ type: "ended", room: activeRoom });
      sessionEnded = true;
      sessionPanelTab = "songs";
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
    showChords = localStorage.getItem("musicociel.songMode") !== "lyrics";
    chordNames = chordNameStyleFromStorage(
      localStorage.getItem("musicociel.chordNames"),
    );
    const savedFontSize = localStorage.getItem("musicociel.fontSize");
    fontSize = songFontSizeFromStorage(
      savedFontSize,
      defaultSongFontSize(window.innerWidth),
    );
  }

  function handleKeyboard(event: KeyboardEvent) {
    if (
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
    const pageDirection = pageDirectionFromKeyboardEvent(event);
    if (pageDirection === undefined) return;
    if (canSetSlide && isViewingLive) {
      event.preventDefault();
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
    window.addEventListener("keydown", closeOpenPlanMenuOnEscape, true);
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
              plan = await planFromSetlist(libraryName, setlistPath, head);
            } catch (cause) {
              console.error("Could not load setlist for local session", cause);
              message = m.errorDetails({
                message: cause instanceof Error ? cause.message : String(cause),
              });
            }
          }
          persisted = createLocalSession({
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
            sessionPanelTab = "songs";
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
      let device: Awaited<ReturnType<typeof ensureDevice>> | undefined;
      try {
        device = await ensureDevice();
      } catch {
        connectivityState.server = "offline";
      }
      if (disposed) return;
      currentDeviceId = device?.id ?? deviceIdentity()?.id ?? "";
      deviceName =
        device?.name ??
        deviceIdentity()?.name ??
        localStorage.getItem("musicociel.deviceName") ??
        defaultGuestName();
      const socketUrl = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`;
      client = new LiveClient({
        url: socketUrl,
        WebSocket: WebSocket as unknown as SocketConstructor,
        token: () =>
          localStorage.getItem("musicociel.deviceToken") ?? undefined,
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
      window.removeEventListener("keydown", closeOpenPlanMenuOnEscape, true);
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
    const songKey = activeEntry
      ? `${activeEntry.library}\u0000${activeEntry.path}`
      : "";
    if (songKey !== pagedSongKey) {
      pagedSongKey = songKey;
      songPage = 0;
      songPageCount = 1;
      itemPages = [];
      sectionPages = [];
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

<svelte:window onclick={closeOpenPlanMenuOnOutside} />

<svelte:head>
  <title>{m.session()} · {m.appName()}</title>
</svelte:head>

{#if accessRevoked}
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
    <header
      class="song-topbar session-topbar z-20 flex h-11 shrink-0 items-center gap-2 border-b border-neutral-200 bg-white px-3 dark:border-neutral-800 dark:bg-neutral-900 md:h-12 md:px-4"
      data-connected={connected}
    >
      <HeaderStart
        sessionPage
        {following}
        ended={sessionEnded}
        onSync={syncToLive}
      />
      <div class="song-identity min-w-0 flex-1">
        <h1 class="truncate text-sm font-semibold tracking-tight md:text-base">
          {currentSongTitle}
        </h1>
        <div
          class="flex min-w-0 items-center gap-1 truncate text-[10px] text-neutral-500 dark:text-neutral-400"
        >
          {#if currentHeaderComments}<span class="truncate">
              {currentHeaderComments}
            </span>{/if}
          {#if currentMetadata?.artist}<span class="truncate">
              {currentMetadata.artist}
            </span>{/if}
          {#if displayedSongKey}
            <span>{labelValue(m.key(), displayedSongKey)}</span>
          {/if}
          {#if capo}<span>{m.capo()} {capo}</span>{/if}
        </div>
      </div>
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
        label={m.settings()}
        class="session-topbar-settings"
        expanded={settingsOpen}
        controls="session-settings"
        onclick={toggleSettings}
      />
      <MoreMenu
        onDisplaySettings={toggleSettings}
        displaySettingsOpen={settingsOpen}
      />
    </header>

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
              {showChords}
              {chordNames}
              sourceKey={sessionDefaultKey}
              semitones={transpose}
              {capo}
              defaultCapo={sessionDefaultCapo}
              {fontSize}
              keyResetLabel={m.resetSessionKey()}
              capoResetLabel={m.resetSessionCapo()}
              editHref={canEditSong && activeEntry
                ? `/lib/${encodeURIComponent(activeEntry.library)}/edit/${activeEntry.path.split("/").map(encodeURIComponent).join("/")}`
                : undefined}
              onModeChange={changeMode}
              onChordNamesChange={changeChordNames}
              onTransposeChange={changeTranspose}
              onTransposeReset={resetTranspose}
              onCapoChange={changeCapo}
              onCapoReset={resetCapo}
              onFontSizeChange={changeFontSize}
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
              onVerticalSwipe={(direction) => browseSong(direction)}
              showPager={false}
              sourceKey={currentMetadata?.key}
              targetKey={sessionDefaultKey}
              {showChords}
              semitones={transpose}
              {capo}
              displayNotation={notationForChordNameStyle(chordNames)}
              {fontSize}
              paged
              bind:page={songPage}
              onPageCount={handleSessionPageCount}
              onPageChange={handleSessionPageChange}
              bind:itemPages
              bind:sectionPages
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

    <Drawer
      open={sessionPanelOpen}
      title={m.sessionPanel()}
      fullScreen
      onClose={() => (sessionPanelOpen = false)}
    >
      <div id="session-panel" class="grid min-w-0 gap-5">
        {#if message}
          <div class="relative h-0">
            <StatusOverlay error={message} />
          </div>
        {/if}
        <div
          class={`grid min-w-0 gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900 ${
            canListParticipants && canShare && !sessionEnded
              ? "grid-cols-3"
              : (canListParticipants || canShare) && !sessionEnded
                ? "grid-cols-2"
                : "grid-cols-1"
          }`}
          role="tablist"
          aria-label={m.sessionPanel()}
        >
          <button
            type="button"
            id="session-songs-button"
            role="tab"
            aria-selected={sessionPanelTab === "songs"}
            aria-controls="session-songs-tab"
            class={`min-h-10 min-w-0 rounded-md px-2 text-sm font-medium transition-colors ${
              sessionPanelTab === "songs"
                ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
                : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
            }`}
            onclick={() => (sessionPanelTab = "songs")}
          >
            {m.songs()}
          </button>
          {#if canListParticipants && !sessionEnded}
            <button
              type="button"
              id="session-people-button"
              role="tab"
              aria-selected={sessionPanelTab === "people"}
              aria-controls="session-people-tab"
              class={`min-h-10 min-w-0 rounded-md px-2 text-sm font-medium transition-colors ${
                sessionPanelTab === "people"
                  ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
                  : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
              }`}
              onclick={() => (sessionPanelTab = "people")}
            >
              {m.people()}
            </button>
          {/if}
          {#if canShare && !sessionEnded}
            <button
              type="button"
              id="session-share-button"
              role="tab"
              aria-selected={sessionPanelTab === "share"}
              aria-controls="session-share-tab"
              class={`min-h-10 min-w-0 rounded-md px-2 text-sm font-medium transition-colors ${
                sessionPanelTab === "share"
                  ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
                  : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
              }`}
              onclick={() => (sessionPanelTab = "share")}
            >
              {m.share()}
            </button>
          {/if}
        </div>
        {#if sessionPanelTab === "share" && canShare && !sessionEnded}
          <div
            id="session-share-tab"
            class="grid min-w-0 gap-4"
            role="tabpanel"
            aria-labelledby="session-share-button"
          >
            {#if showLoopbackServerHint}
              <p class="text-sm text-amber-800 dark:text-amber-200" role="note">
                {m.loopbackServerHint()}
              </p>
            {/if}
            {#if showLanAddressSelector}
              <label class="grid gap-1">
                <span
                  class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
                >
                  {m.followAddress()}
                </span>
                <select
                  value={selectedServerUrl}
                  onchange={selectServerUrl}
                  class="min-h-10 min-w-0 rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                >
                  {#each serverUrls as url (url)}
                    <option value={url}>{url}</option>
                  {/each}
                </select>
              </label>
            {/if}
            <AccessLinks
              serverBaseUrl={selectedServerUrl}
              scope={sessionScope}
              active={sessionPanelTab === "share"}
              ended={sessionEnded}
              refreshVersion={linksRevision}
            />
            <SessionDisplays
              room={routeRoom}
              active={sessionPanelTab === "share"}
            />
          </div>
        {:else if sessionPanelTab === "people" && canListParticipants && !sessionEnded}
          <div
            id="session-people-tab"
            class="grid gap-4"
            role="tabpanel"
            aria-labelledby="session-people-button"
          >
            <SessionPeople
              scope={sessionScope}
              rights={sessionRights}
              {participants}
              {currentDeviceId}
              {canManageRights}
              active={sessionPanelTab === "people"}
              ended={sessionEnded}
              refreshVersion={peopleRevision}
            />
          </div>
        {:else}
          <div
            id="session-songs-tab"
            class="grid gap-4"
            role="tabpanel"
            aria-labelledby="session-songs-button"
          >
            <section class="grid gap-2">
              <div class="flex items-center justify-between gap-2">
                <h2
                  class="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
                >
                  {m.songs()}
                </h2>
                <Badge>{snapshot.plan.length}</Badge>
              </div>
              {#if snapshot.plan.length}
                <div class="grid gap-2">
                  {#each snapshot.plan as entry, index (entry.id)}
                    <article
                      class={`plan-row flex min-h-[52px] min-w-0 items-center gap-1 rounded-lg border px-1.5 py-1 md:gap-2 md:px-2 ${
                        activeEntry?.id === entry.id
                          ? "bg-brand-50/70 dark:bg-brand-950/60"
                          : "bg-white dark:bg-neutral-900"
                      }`}
                      data-live={liveEntry?.id === entry.id}
                    >
                      <button
                        class="min-w-0 flex-1 text-left"
                        aria-current={activeEntry?.id === entry.id
                          ? "true"
                          : undefined}
                        onclick={() => viewEntry(entry.id)}
                      >
                        <span
                          class="block truncate text-sm font-semibold hover:text-brand-800 dark:hover:text-brand-200"
                        >
                          {sessionEntryTitle(entry)}
                        </span>
                        {#if entry.artist || songContents.get(entry.id)}
                          <span
                            class="block truncate text-[11px] text-neutral-500 dark:text-neutral-400"
                          >
                            {entry.artist ??
                              (songContents.get(entry.id)
                                ? metadata(songContents.get(entry.id)!.song)
                                    .artist
                                : "")}
                          </span>
                        {/if}
                      </button>
                      {#if entry.key}
                        <Badge variant="brand">
                          {displayedKeyForChords(
                            entry.key,
                            undefined,
                            0,
                            0,
                            notationForChordNameStyle(chordNames),
                          )}
                        </Badge>
                      {/if}
                      {#if entry.capo !== undefined}
                        <span
                          class="hidden shrink-0 text-[11px] text-neutral-500 sm:inline dark:text-neutral-400"
                        >
                          {m.capo()}
                          {entry.capo}
                        </span>
                      {/if}
                      {#if liveEntry?.id === entry.id}
                        <span
                          class="size-2 shrink-0 rounded-full bg-brand-600"
                          title={m.live()}
                          aria-label={m.live()}
                        ></span>
                      {/if}
                      {#if canSetSong || canEditPlan}
                        <div class="hidden shrink-0 items-center gap-1 md:flex">
                          {#if planRowActions(entry).makeCurrent && planRowActions(entry).makeCurrentEntryId === entry.id}
                            <IconButton
                              icon={CirclePlay}
                              label={m.makeCurrent()}
                              disabled={sessionEnded}
                              onclick={() => makeCurrent(entry.id)}
                            />
                          {/if}
                          {#if canEditPlan}
                            <IconButton
                              icon={Settings2}
                              label={m.keyAndCapo()}
                              disabled={sessionEnded}
                              onclick={() => void editPlanKeyCapo(entry, index)}
                            />
                            <IconButton
                              icon={MoveUp}
                              label={m.moveUp()}
                              disabled={sessionEnded || index === 0}
                              onclick={() => movePlanEntry(entry.id, -1)}
                            />
                            <IconButton
                              icon={MoveDown}
                              label={m.moveDown()}
                              disabled={sessionEnded ||
                                index === snapshot.plan.length - 1}
                              onclick={() => movePlanEntry(entry.id, 1)}
                            />
                            <IconButton
                              icon={Trash2}
                              label={m.remove()}
                              disabled={sessionEnded}
                              onclick={() => removePlanEntry(entry.id)}
                            />
                          {/if}
                        </div>
                        <div class="shrink-0 md:hidden">
                          <IconButton
                            icon={MoreHorizontal}
                            label={m.actions()}
                            controls={planMenuId(index)}
                            onclick={(event) => togglePlanMenu(event, index)}
                          />
                          <div
                            id={planMenuId(index)}
                            popover="manual"
                            class="plan-actions-popover fixed z-50 m-0 grid w-56 max-h-[calc(100dvh-1rem)] gap-1 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                          >
                            {#if planRowActions(entry).makeCurrent && planRowActions(entry).makeCurrentEntryId === entry.id}
                              <button
                                type="button"
                                class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                                disabled={sessionEnded}
                                onclick={() => {
                                  closePlanMenu(index);
                                  makeCurrent(entry.id);
                                }}
                              >
                                <CirclePlay size={18} aria-hidden="true" />
                                <span>{m.makeCurrent()}</span>
                              </button>
                            {/if}
                            {#if canEditPlan}
                              <button
                                type="button"
                                class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                                disabled={sessionEnded}
                                onclick={() =>
                                  void editPlanKeyCapo(entry, index)}
                              >
                                <Settings2 size={18} aria-hidden="true" />
                                <span>{m.keyAndCapo()}</span>
                              </button>
                              <button
                                type="button"
                                class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                                disabled={sessionEnded || index === 0}
                                onclick={() => {
                                  closePlanMenu(index);
                                  movePlanEntry(entry.id, -1);
                                }}
                              >
                                <MoveUp size={18} aria-hidden="true" />
                                <span>{m.moveUp()}</span>
                              </button>
                              <button
                                type="button"
                                class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                                disabled={sessionEnded ||
                                  index === snapshot.plan.length - 1}
                                onclick={() => {
                                  closePlanMenu(index);
                                  movePlanEntry(entry.id, 1);
                                }}
                              >
                                <MoveDown size={18} aria-hidden="true" />
                                <span>{m.moveDown()}</span>
                              </button>
                              <button
                                type="button"
                                class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                                disabled={sessionEnded}
                                onclick={() => {
                                  closePlanMenu(index);
                                  removePlanEntry(entry.id);
                                }}
                              >
                                <Trash2 size={18} aria-hidden="true" />
                                <span>{m.remove()}</span>
                              </button>
                            {/if}
                          </div>
                        </div>
                      {/if}
                    </article>
                  {/each}
                </div>
              {:else}
                <p class="text-sm text-neutral-500 dark:text-neutral-400">
                  {m.noPlan()}
                </p>
              {/if}
              {#if canEditPlan && !sessionEnded}
                <div class="grid gap-2 pt-1">
                  <Button
                    icon={Search}
                    onclick={() => (globalSearchOpen = true)}
                  >
                    {m.addSong()}
                  </Button>
                </div>
              {/if}
            </section>

            <section
              class="grid gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800"
            >
              <h2
                class="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
              >
                {m.actions()}
              </h2>
              <Button
                variant="secondary"
                icon={Monitor}
                disabled={sessionEnded}
                onclick={openProjector}
              >
                {m.openProjector()}
              </Button>
              {#if canManageRights && !sessionEnded}
                <Button variant="danger" icon={Trash2} onclick={endSession}>
                  {m.endSession()}
                </Button>
              {/if}
            </section>
          </div>
        {/if}
      </div>
    </Drawer>
    <Drawer
      open={Boolean(keyCapoEntry)}
      title={m.keyAndCapoDialog()}
      onClose={() => (keyCapoEntry = undefined)}
    >
      <div class="grid gap-4">
        <div class="grid gap-1 text-sm">
          <span
            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >
            {m.key()}
          </span>
          <KeyTransposeControl
            label={m.key()}
            resetLabel={m.resetSongKey()}
            sourceKey={keyCapoMetadata?.key}
            value={planKeyValue}
            defaultValue={0}
            display={notationForChordNameStyle(chordNames)}
            disabled={planKeyOptions.length === 0}
            onChange={changePlanKey}
            onReset={() => (keyDraft = "")}
          />
          {#if planKeyOptions.length === 0}
            <span class="text-xs text-neutral-500 dark:text-neutral-400">
              {m.keySourceUnavailable()}
            </span>
          {/if}
        </div>
        <div class="grid gap-1">
          <span
            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >
            {m.capo()}
          </span>
          <CapoControl
            label={m.capo()}
            resetLabel={m.resetSongCapo()}
            value={capoDraft}
            defaultValue={planDefaultCapo}
            onChange={(value) =>
              (capoDraft = value === planDefaultCapo ? undefined : value)}
            onReset={() => (capoDraft = undefined)}
          />
        </div>
        <div class="flex justify-end gap-2">
          <Button
            variant="secondary"
            onclick={() => (keyCapoEntry = undefined)}
          >
            {m.cancel()}
          </Button>
          <Button onclick={savePlanKeyCapo}>
            {m.save()}
          </Button>
        </div>
      </div>
    </Drawer>
  </div>
{/if}

{#if joinNamePromptOpen}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
  >
    <div
      class="grid w-full max-w-md gap-4 rounded-t-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl"
      role="dialog"
      aria-modal="true"
      aria-label={m.yourName()}
      {@attach dismissDialogOnEscape(() => void finishJoinNamePrompt(false))}
    >
      <div>
        <h2 class="text-base font-semibold">{m.yourName()}</h2>
        <p class="mt-1 text-sm text-neutral-600 dark:text-neutral-300">
          {m.firstJoinPrompt()}
        </p>
      </div>
      <label class="grid gap-1 text-sm">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.yourName()}
        </span>
        <input
          bind:value={pseudoDraft}
          maxlength="60"
          autocomplete="nickname"
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>
      <div class="flex justify-end gap-2">
        <Button
          variant="secondary"
          onclick={() => void finishJoinNamePrompt(false)}
        >
          {m.skip()}
        </Button>
        <Button onclick={() => void finishJoinNamePrompt(true)}>
          {m.saveName()}
        </Button>
      </div>
    </div>
  </div>
{/if}

<style>
  .plan-actions-popover[popover]:not(:popover-open) {
    display: none;
  }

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
