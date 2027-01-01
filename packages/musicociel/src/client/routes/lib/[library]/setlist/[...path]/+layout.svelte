<script lang="ts">
  import SetlistListView from "./SetlistListView.svelte";
  import SetlistSongSettings from "./SetlistSongSettings.svelte";
  import SetlistSongView from "./SetlistSongView.svelte";
  import NewSessionDialog from "#lib/ui/NewSessionDialog.svelte";
  import type { NewSessionRequest } from "#lib/session-links";
  import { storedChordNameStyle } from "#lib/chord-style";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    canStartLocalSessions,
    canStartRemoteSessions,
  } from "#lib/session-availability";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { onMount, setContext, type Snippet } from "svelte";
  import {
    INLINE_EDITING,
    NEW_ENTRY,
    type InlineEditing,
  } from "../../../../inline-editing.js";
  import { SvelteMap } from "svelte/reactivity";
  import { installUnsavedGuard } from "../../../../unsaved-guard.js";
  import {
    Check,
    CirclePlay,
    ListMusic,
    Pencil,
    Play,
    Save,
    Settings2,
    X,
  } from "@lucide/svelte";
  import { metadata, type ChordProSong } from "@musicociel/chordpro";
  import {
    abcPlaybackPositionsAt,
    abcPlaybackTimeAtPosition,
    type AbcPlaybackPosition,
  } from "../../../../../../core/abc-playback.js";
  import { setAppLinkParam } from "../../../../../../core/app-link.js";
  import {
    resolveSetlistReference,
    type InlineLeadsheet,
    type Setlist,
    type SetlistEntry,
  } from "@musicociel/format";
  import {
    parseSongOrEmpty,
    songTitleFromPath,
  } from "../../../../../../core/index.js";
  import { v4 as randomUuidV4 } from "uuid";
  import {
    loadApiConfig,
    getLibraries,
    hasLibraryRight,
    principalKey,
    type ApiConfig,
    appLinkParams,
  } from "#lib/api";
  import { abcAudioTransposition } from "#lib/abc";
  import { capoFromInput } from "#lib/capo";
  import {
    playbackSeek,
    playbackState,
    startPlaylistPlayback,
  } from "#lib/playback-controller.svelte.js";
  import {
    buildSetlistEntryForSong,
    clearCurrentSetlist,
    clearSetlistDraft,
    getSetlistDraft,
    saveSetlistDraft,
    setCurrentSetlist,
    setlistDraftUpdatedEvent,
    buildInlineSessionEntry,
  } from "#lib/current-list";
  import { showCurrentSessionToast } from "#lib/current-session";
  import type { GlobalSearchSong } from "#lib/global-search";
  import {
    canEditLocalSongLibrary,
    isLocalLibraryId,
    localRepositories,
    supportsDirectoryPicker,
  } from "#lib/local-repositories";
  import { libraryDisplayName } from "#lib/library-display";
  import * as m from "#lib/paraglide/messages.js";
  import { repositories } from "#lib/repositories";
  import {
    hasKeyboardModifiers,
    hasOpenKeyboardOverlay,
    pageDirectionFromKeyboardEvent,
    shouldIgnoreSessionShortcut,
  } from "#lib/session-state";
  import {
    appendSong,
    canStartSetlistSession,
    deleteSong,
    editSong,
    InvalidSetlistCapoError,
    InvalidSetlistPathError,
    normalizeSetlistPath,
    parseSetlistDraft,
    relocateSetlistReferences,
    renameSetlist,
    reorderSong,
  } from "#lib/setlist";
  import {
    defaultSongFontSize,
    displayedSongKey as displayedKeyForChords,
    effectiveSourceKey,
    keyTransposition,
    isScoreOnlySong,
    notationForChordNameStyle,
    SCORE_ZOOM_DEFAULT,
    scoreZoomFromStorage,
    songDisplayModeFromStorage,
    songFontSizeFromStorage,
    type ChordNameStyle,
    type SongDisplayMode,
  } from "#lib/song-layout";
  import {
    RepositoryAccessError,
    RepositoryConflictError,
  } from "@musicociel/repository";
  import EntryOptionsDrawer from "#lib/EntryOptionsDrawer.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import SongHeaderIdentity from "#lib/SongHeaderIdentity.svelte";
  import SongMetadataDrawer from "#lib/SongMetadataDrawer.svelte";
  import {
    closeSongMetadataDrawer,
    openSongMetadataDrawer,
    songMetadataDrawerHref,
    songMetadataDrawerOpen,
  } from "../../../../song-metadata-drawer.js";
  import SongListEditor, {
    type SongListItem,
  } from "#lib/SongListEditor.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import CopyToLibraryDrawer from "#lib/ui/CopyToLibraryDrawer.svelte";
  import DownloadDialog from "#lib/ui/DownloadDialog.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";
  import { useBackOrFallback } from "../../../../back-or-fallback.js";
  import { libraryFileParentHref } from "../../../../library-routes.js";

  const library = $derived(page.params.library ?? "");
  const routePath = $derived(page.params.path ?? "");
  const isNew = $derived(!routePath);
  const isLocalLib = $derived(isLocalLibraryId(library));
  const returnToLibrary = useBackOrFallback(() =>
    libraryFileParentHref(library, isNew ? pathInput : routePath),
  );

  let apiConfig = $state<ApiConfig>();
  let libraryHeads = $state<Array<{ id: string; name: string }>>([]);
  let pathInput = $state("setlists/new.musicociel");
  let source = $state(
    `format: musicociel/1\ntype: setlist\ntitle: New Setlist\nentries: []\n`,
  );
  let savedSource = $state("");
  let baseCommit = $state("");
  let setlist = $state<Setlist>({
    format: "musicociel/1",
    type: "setlist",
    title: "New Setlist",
    entries: [],
  });
  let parseError = $state("");
  let loading = $state(true);
  let loadError = $state("");
  let message = $state("");
  let dirty = $state(false);
  let saving = $state(false);
  let canEdit = $state(false);
  let deleteConfirmOpen = $state(false);
  let deleting = $state(false);
  let copyOpen = $state(false);
  let downloadOpen = $state(false);
  let globalSearchOpen = $state(false);

  // Title editing
  let editingTitle = $state(false);
  let titleDraft = $state("");

  let optionsEntryId = $state<string | undefined>(undefined);

  // Unified viewer/editor shell state
  let viewMode = $state<"list" | "song">("list");
  let activeEntryId = $state<string | undefined>(undefined);
  let settingsOpen = $state(false);
  const metadataOpen = $derived(songMetadataDrawerOpen(page.url.hash));
  const metadataOpenHref = $derived(
    songMetadataDrawerHref(page.url.hash, true),
  );
  const metadataCloseHref = $derived(
    songMetadataDrawerHref(page.url.hash, false),
  );
  let displayMode = $state<SongDisplayMode>("chords");
  let chordNames = $state<ChordNameStyle>("source");
  let transpose = $state(0);
  let capo = $state(0);
  let fontSize = $state(24);
  let scoreZoom = $state(SCORE_ZOOM_DEFAULT);
  let songPage = $state(0);
  let songPageCount = $state(1);
  let followPlaybackInSetlist = $state(false);
  let pendingSongHash = $state<string | undefined>(undefined);

  // Loaded songs cache (keyed by entry source signature)
  let loadedSongs = new SvelteMap<
    string,
    { sourceKey: string; song: ChordProSong; text: string }
  >();
  let loadingSongIds = new SvelteMap<
    string,
    { key: string; promise: Promise<void> }
  >();
  let songLoadError = $state("");

  // Touch swipe for song view
  let touchStartX = 0;
  let touchStartY = 0;

  let skipUnsavedGuard = false;
  let skipNextLoadForPath = "";
  installUnsavedGuard(
    () => dirty && !saving,
    m.confirmLeaveEditor(),
    (to) =>
      skipUnsavedGuard ||
      (to?.route.id?.startsWith("/lib/[library]/setlist/[...path]") === true &&
        to.params?.library === library &&
        to.params.path === routePath),
  );

  let linkFolderInput = $state<HTMLInputElement | undefined>(undefined);
  const showLinkedFilesBanner = $derived(
    library === "local:files" &&
      !isNew &&
      setlist.entries.some((entry) => Boolean(entry.extends)),
  );

  async function navigateToSetlistInFolder(folderId: string) {
    const backend = localRepositories.get(folderId);
    const files = backend ? await backend.list().catch(() => []) : [];
    const fileName = routePath.split("/").pop();
    const match = files.find((f) => f.path.split("/").pop() === fileName);
    if (match) {
      await goto(
        resolve("/lib/[library]/setlist/[...path]", {
          library: folderId,
          path: match.path,
        }),
      );
    } else {
      await goto(resolve("/"));
    }
  }

  async function openFolderForLinkedFiles() {
    if (supportsDirectoryPicker()) {
      const opened = await localRepositories.pickAndOpenFolder();
      if (opened) await navigateToSetlistInFolder(opened.id);
      return;
    }
    linkFolderInput?.click();
  }

  async function handleLinkFolderInput(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0) return;
    const opened = await localRepositories.openFolderSnapshot(files);
    input.value = "";
    if (opened) await navigateToSetlistInFolder(opened.id);
  }

  function handlePathInput(value: string) {
    try {
      pathInput = normalizeSetlistPath(value);
    } catch {
      pathInput = value;
    }
  }

  // Start session
  let sessionRequest = $state<NewSessionRequest>();

  const referencePath = $derived(isNew ? pathInput : routePath);

  const canCreateRemoteSession = $derived(
    canStartRemoteSessions(apiConfig, connectivityState.server),
  );
  const canUseLocalSessions = $derived(canStartLocalSessions(apiConfig));
  const canStartSession = $derived(
    canStartSetlistSession({
      creating: isNew,
      dirty,
      parseError,
      loading,
      loadError,
    }) &&
      (canCreateRemoteSession || canUseLocalSessions),
  );

  const activeEntryIndex = $derived(
    activeEntryId
      ? setlist.entries.findIndex((entry) => entry.id === activeEntryId)
      : -1,
  );
  const activeEntry = $derived(
    activeEntryIndex >= 0 ? setlist.entries[activeEntryIndex] : undefined,
  );
  const activeLoaded = $derived(
    activeEntry ? loadedSongs.get(activeEntry.id) : undefined,
  );
  const activeSong = $derived(activeLoaded?.song);
  const activeMetadata = $derived(
    activeSong ? metadata(activeSong) : undefined,
  );
  const entryDefaultKey = $derived(
    effectiveSourceKey(activeMetadata?.key, activeEntry?.key),
  );
  const entryDefaultCapo = $derived(
    activeEntry?.capo ?? capoFromInput(String(activeMetadata?.capo ?? 0)) ?? 0,
  );
  const activeKeyShift = $derived(
    activeEntry?.key && activeMetadata?.key
      ? (keyTransposition(activeMetadata.key, activeEntry.key) ?? 0)
      : 0,
  );
  const displayedSongKey = $derived(
    displayedKeyForChords(
      entryDefaultKey,
      undefined,
      transpose,
      capo,
      notationForChordNameStyle(chordNames),
    ),
  );
  const activeResolvedRef = $derived.by(() => {
    if (!activeEntry?.extends) return undefined;
    try {
      return resolveSetlistReference(
        library,
        referencePath,
        activeEntry.extends,
      );
    } catch {
      return undefined;
    }
  });
  const canEditActiveLibrarySong = $derived(
    Boolean(
      activeResolvedRef &&
      ((isLocalLibraryId(activeResolvedRef.library) &&
        canEditLocalSongLibrary(activeResolvedRef.library)) ||
        apiConfig?.superuser ||
        hasLibraryRight(
          apiConfig?.roles.libraries,
          activeResolvedRef.library,
          "editor",
        )),
    ),
  );

  const activeEditHref = $derived.by(() => {
    if (!activeEntry) return undefined;
    if (activeEntry.leadsheet) {
      if (!canEdit) return undefined;
      return resolve("/lib/[library]/setlist/[...path]/entry/[entry]", {
        library,
        path: routePath,
        entry: activeEntry.id,
      });
    }
    if (!canEditActiveLibrarySong || !activeResolvedRef) return undefined;
    return resolve("/lib/[library]/edit/[...path]", {
      library: activeResolvedRef.library,
      path: activeResolvedRef.path,
    });
  });

  const playlistId = $derived(`${library}\0${routePath}`);
  const activePlaybackPositions = $derived.by<AbcPlaybackPosition[]>(() => {
    const item = playbackState.item;
    const timeline = playbackState.scoreTimeline;
    if (
      item?.kind !== "playlist-entry" ||
      item.playlistId !== playlistId ||
      item.entryId !== activeEntryId ||
      !timeline
    ) {
      return [];
    }
    const track = playbackState.mt.tracks.find(
      (entry) => entry.generated === "abc-score",
    );
    if (!track?.loaded) return [];
    const scoreTime = playbackState.mt.currentTime - track.offset;
    if (scoreTime < 0) return [];
    return abcPlaybackPositionsAt(timeline, scoreTime);
  });

  function entryPlaybackHref(entryId: string, follow = false): string {
    const base = resolve("/lib/[library]/setlist/[...path]", {
      library,
      path: routePath,
    });
    const linked = setAppLinkParam(base, "song", entryId);
    return follow ? setAppLinkParam(linked, "follow", "1") : linked;
  }

  function entryPlaybackSongRef(entry: SetlistEntry) {
    if (!entry.extends) return undefined;
    try {
      const ref = resolveSetlistReference(
        library,
        referencePath,
        entry.extends,
      );
      return { library: ref.library, path: ref.path };
    } catch {
      return undefined;
    }
  }

  function playlistPlaybackEntries() {
    return setlist.entries.map((entry) => {
      const songRef = entryPlaybackSongRef(entry);
      return {
        entryId: entry.id,
        title: entryTitle(entry),
        returnHref: entryPlaybackHref(entry.id, true),
        ...(songRef ? { songRef } : {}),
        loadSong: async () => {
          await ensureEntryLoaded(entry);
          const loaded = loadedSongs.get(entry.id);
          if (!loaded) throw new Error("Playlist song is unavailable");
          const meta = metadata(loaded.song);
          return {
            song: loaded.song,
            audioTransposition: abcAudioTransposition(meta.key, entry.key, 0),
            title: meta.title || entryTitle(entry),
          };
        },
      };
    });
  }

  function playPlaylist(startIndex = 0): void {
    if (!setlist.entries.length || parseError) return;
    void startPlaylistPlayback({
      playlistId,
      playlistTitle: setlist.title || routePath,
      entries: playlistPlaybackEntries(),
      startIndex,
    }).catch((cause) => {
      console.error("Playlist playback failed", cause);
    });
  }

  function handleSelectPlaybackPosition(position: AbcPlaybackPosition): void {
    const timeline = playbackState.scoreTimeline;
    if (!timeline) return;
    const time = abcPlaybackTimeAtPosition(timeline, position);
    if (time === undefined) return;
    const track = playbackState.mt.tracks.find(
      (entry) => entry.generated === "abc-score",
    );
    playbackSeek(time + (track?.offset ?? 0));
  }

  const optionsEntry = $derived(
    optionsEntryId
      ? setlist.entries.find((entry) => entry.id === optionsEntryId)
      : undefined,
  );
  const optionsSongMetadata = $derived.by(() => {
    if (!optionsEntry) return undefined;
    const loaded = loadedSongs.get(optionsEntry.id);
    return loaded ? metadata(loaded.song) : undefined;
  });

  let { children }: { children: Snippet } = $props();
  const onEntryRoute = $derived(
    page.route.id === "/lib/[library]/setlist/[...path]/entry/[entry]",
  );

  function entrySourceKey(entry: SetlistEntry): string {
    if (entry.leadsheet) {
      return `inline\0${entry.leadsheet.type}\0${entry.leadsheet.content}`;
    }
    return `ref\0${library}\0${referencePath}\0${entry.extends ?? ""}`;
  }

  function entryTitle(entry: SetlistEntry): string {
    const loaded = loadedSongs.get(entry.id);
    const metaTitle = loaded ? metadata(loaded.song).title : undefined;
    if (entry.title?.trim()) return entry.title.trim();
    if (metaTitle) return metaTitle;
    if (entry.extends) {
      try {
        const ref = resolveSetlistReference(
          library,
          referencePath,
          entry.extends,
        );
        return songTitleFromPath(ref.path) || ref.path;
      } catch {
        return entry.extends;
      }
    }
    return m.newInlineSongTitle();
  }

  function entryArtist(entry: SetlistEntry): string | undefined {
    const loaded = loadedSongs.get(entry.id);
    return loaded ? metadata(loaded.song).artist : undefined;
  }

  function entryLibraryLabel(entry: SetlistEntry): string | undefined {
    if (!entry.extends) return undefined;
    try {
      const ref = resolveSetlistReference(
        library,
        referencePath,
        entry.extends,
      );
      return ref.library !== library
        ? libraryDisplayName(ref.library, libraryHeads)
        : undefined;
    } catch {
      return undefined;
    }
  }

  const listItems = $derived<SongListItem[]>(
    setlist.entries.map((entry) => ({
      id: entry.id,
      title: entryTitle(entry),
      artist: entryArtist(entry),
      key: entry.key,
      capo: entry.capo,
      comment: entry.comment,
      libraryLabel: entryLibraryLabel(entry),
      isInline: Boolean(entry.leadsheet),
      isActive: viewMode === "song" && activeEntryId === entry.id,
    })),
  );

  async function ensureEntryLoaded(entry: SetlistEntry): Promise<void> {
    const key = entrySourceKey(entry);
    const existing = loadedSongs.get(entry.id);
    if (existing?.sourceKey === key) return;
    if (entry.leadsheet) {
      const parsed = parseSongOrEmpty(
        "",
        entry.leadsheet.content,
        entry.leadsheet.type,
      );
      loadedSongs.set(entry.id, {
        sourceKey: key,
        song: parsed.song,
        text: entry.leadsheet.content,
      });
      return;
    }
    if (!entry.extends) return;
    const entrySourcePath = entry.extends;
    const existingLoad = loadingSongIds.get(entry.id);
    if (existingLoad?.key === key) return existingLoad.promise;
    const pending = { key, promise: Promise.resolve() };
    loadingSongIds.set(entry.id, pending);
    pending.promise = (async () => {
      try {
        const target = resolveSetlistReference(
          library,
          referencePath,
          entrySourcePath,
        );
        await repositories.init();
        const targetBackend = await repositories.get(target.library);
        if (!targetBackend)
          throw new Error(`Library not found: ${target.library}`);
        const text = await targetBackend.readText(target.path);
        const parsed = parseSongOrEmpty(target.path, text);
        loadedSongs.set(entry.id, {
          sourceKey: key,
          song: parsed.song,
          text,
        });
      } catch {
        if (activeEntryId === entry.id) songLoadError = m.error();
      } finally {
        if (loadingSongIds.get(entry.id) === pending) {
          loadingSongIds.delete(entry.id);
        }
      }
    })();
    return pending.promise;
  }

  function currentDraftOwner(): string {
    return isLocalLib ? "local" : principalKey(apiConfig);
  }

  function applySource(value: string, markDirty = true) {
    source = value;
    try {
      setlist = parseSetlistDraft(value);
      parseError = "";
    } catch (cause) {
      parseError =
        cause instanceof InvalidSetlistCapoError
          ? m.invalidCapo()
          : cause instanceof Error
            ? cause.message
            : m.error();
    }
    if (markDirty) {
      dirty = true;
      message = "";
      if (!isNew && !parseError && canEdit) {
        const owner = currentDraftOwner();
        saveSetlistDraft(
          library,
          routePath,
          value,
          savedSource,
          undefined,
          owner,
        );
        setCurrentSetlist({
          library,
          path: routePath,
          name: setlist.title || routePath,
          canEdit,
          owner,
        });
      }
    }
  }

  async function loadSetlist() {
    if (!isNew && skipNextLoadForPath && skipNextLoadForPath === routePath) {
      skipNextLoadForPath = "";
      return;
    }
    skipNextLoadForPath = "";
    loading = true;
    loadError = "";
    message = "";
    parseError = "";
    dirty = false;
    canEdit = false;
    baseCommit = "";
    loadedSongs.clear();
    try {
      apiConfig = await loadApiConfig().catch(() => undefined);
      libraryHeads = await getLibraries().catch(() => []);
      await repositories.init();
      const backend = await repositories.get(library);
      if (!backend) {
        loadError = m.setlistLoadFailed();
        return;
      }
      canEdit = isLocalLib
        ? backend.access === "write" || backend.kind === "local-files"
        : Boolean(
            apiConfig?.superuser ||
            hasLibraryRight(apiConfig?.roles.libraries, library, "editor"),
          );

      if (isNew) {
        const files = await backend.list().catch(() => []);
        const paths = files.map((f) => f.path);
        const today = new Date().toISOString().slice(0, 10);
        const folder = appLinkParams(page.url.hash).get("folder") ?? "setlists";
        const prefix = folder ? `${folder}/` : "";
        let counter = 1;
        let candidate = `${prefix}${today}-${counter}.musicociel`;
        while (paths.includes(candidate)) {
          counter += 1;
          candidate = `${prefix}${today}-${counter}.musicociel`;
        }
        pathInput = candidate;
        savedSource = "";
        applySource(
          `format: musicociel/1\ntype: setlist\ntitle: New Setlist\nentries: []\n`,
          false,
        );
        dirty = true;
      } else {
        const [loaded, head] = await Promise.all([
          backend.readText(routePath),
          backend.head ? backend.head().catch(() => "") : Promise.resolve(""),
        ]);
        baseCommit = head ?? "";
        savedSource = loaded;
        const owner = currentDraftOwner();
        const draft = canEdit
          ? getSetlistDraft(library, routePath, undefined, owner)
          : null;
        if (draft && draft.draftSource !== loaded) {
          applySource(draft.draftSource, false);
          dirty = true;
        } else {
          if (draft) clearSetlistDraft(library, routePath, undefined, owner);
          applySource(loaded, false);
          dirty = false;
        }
        setCurrentSetlist({
          library,
          path: routePath,
          name: setlist.title || routePath,
          canEdit,
          owner,
        });
      }
    } catch {
      loadError = m.setlistLoadFailed();
    } finally {
      loading = false;
    }
  }

  async function save() {
    if (!canEdit || parseError || saving) return;
    saving = true;
    message = "";
    try {
      const targetPath = normalizeSetlistPath(isNew ? pathInput : routePath);
      const sourceBeforeSave = source;
      const sourceToSave = isNew
        ? relocateSetlistReferences(sourceBeforeSave, referencePath, targetPath)
        : sourceBeforeSave;
      await repositories.init();
      const backend = await repositories.get(library, { access: "write" });
      if (!backend) {
        message = m.forbidden();
        return;
      }
      const writeResult = await backend.write(
        [{ path: targetPath, content: sourceToSave }],
        {
          message: isNew
            ? `Create setlist ${targetPath}`
            : `Update setlist ${targetPath}`,
          ...(baseCommit && !isNew ? { expectedHead: baseCommit } : {}),
        },
      );
      if (writeResult?.head) baseCommit = writeResult.head;
      savedSource = sourceToSave;
      const editedDuringSave = source !== sourceBeforeSave;
      if (isNew && editedDuringSave) {
        source = relocateSetlistReferences(source, referencePath, targetPath);
      }
      dirty = editedDuringSave;
      const owner = currentDraftOwner();
      if (!editedDuringSave) {
        clearSetlistDraft(
          library,
          isNew ? targetPath : routePath,
          undefined,
          owner,
        );
      } else {
        saveSetlistDraft(
          library,
          targetPath,
          source,
          savedSource,
          undefined,
          owner,
        );
      }
      setCurrentSetlist({
        library,
        path: targetPath,
        name: setlist.title || targetPath,
        canEdit,
        owner,
      });
      message = m.setlistSaved();
      if (isNew) {
        skipNextLoadForPath = targetPath;
        skipUnsavedGuard = true;
        try {
          await goto(
            resolve("/lib/[library]/setlist/[...path]", {
              library,
              path: targetPath,
            }),
            { replaceState: true },
          );
        } finally {
          skipUnsavedGuard = false;
        }
      }
    } catch (cause) {
      if (cause instanceof InvalidSetlistPathError) {
        message = m.invalidPath();
      } else if (cause instanceof RepositoryConflictError) {
        message = m.conflict();
      } else if (cause instanceof RepositoryAccessError) {
        message = m.forbidden();
      } else {
        message = m.error();
      }
    } finally {
      saving = false;
    }
  }

  async function deleteSetlistFile() {
    if (!canEdit || isNew || deleting) return;
    deleteConfirmOpen = false;
    deleting = true;
    try {
      await repositories.init();
      const backend = await repositories.get(library, { access: "write" });
      if (!backend) {
        message = m.forbidden();
        return;
      }
      await backend.delete(
        routePath,
        baseCommit ? { expectedHead: baseCommit } : undefined,
      );
      clearSetlistDraft(library, routePath, undefined, currentDraftOwner());
      clearCurrentSetlist(library, routePath);
      await goto(resolve("/"));
    } catch (cause) {
      if (cause instanceof RepositoryConflictError) message = m.conflict();
      else if (cause instanceof RepositoryAccessError) message = m.forbidden();
      else message = m.error();
    } finally {
      deleting = false;
    }
  }

  async function handleAddSongFromSearch(song: GlobalSearchSong) {
    if (!canEdit || parseError) return;
    const { entry, inlined } = await buildSetlistEntryForSong(
      library,
      referencePath,
      {
        library: song.library,
        path: song.path,
        title: song.title,
        artist: song.artist,
      },
    );
    applySource(appendSong(source, entry));
    if (inlined) {
      showCurrentSessionToast({ message: m.localSongInlined() });
    }
  }

  async function convertToInline(id: string) {
    const entry = setlist.entries.find((item) => item.id === id);
    if (!entry?.extends || !canEdit || parseError) return;
    try {
      const target = resolveSetlistReference(
        library,
        referencePath,
        entry.extends,
      );
      const { leadsheet, title } = await buildInlineSessionEntry(id, {
        ...target,
        title: entry.title,
      });
      applySource(
        editSong(source, id, { extends: undefined, leadsheet, title }),
      );
      loadedSongs.delete(id);
      const updated = setlist.entries.find((item) => item.id === id);
      if (updated) void ensureEntryLoaded(updated);
    } catch (cause) {
      console.error("Could not convert the entry to an inline song", cause);
      message = m.error();
    }
  }

  function editInlineSong(id: string) {
    void goto(
      resolve("/lib/[library]/setlist/[...path]/entry/[entry]", {
        library,
        path: routePath,
        entry: id,
      }),
    );
  }

  function moveItem(id: string, toIndex: number) {
    if (!canEdit || parseError) return;
    applySource(reorderSong(source, id, toIndex));
  }

  function removeItem(id: string) {
    if (!canEdit || parseError) return;
    applySource(deleteSong(source, id));
    loadedSongs.delete(id);
    if (activeEntryId === id) {
      activeEntryId = setlist.entries[0]?.id;
      if (!activeEntryId) viewMode = "list";
    }
  }

  async function openEntryOptions(id: string) {
    const entry = setlist.entries.find((item) => item.id === id);
    if (!entry) return;
    await ensureEntryLoaded(entry);
    optionsEntryId = id;
  }

  function saveEntryOptions(values: {
    key: string | undefined;
    capo: number | undefined;
    comment: string | undefined;
  }) {
    if (!optionsEntryId || !canEdit || parseError) return;
    applySource(
      editSong(source, optionsEntryId, {
        key: values.key,
        capo: values.capo,
        comment: values.comment,
      }),
    );
    optionsEntryId = undefined;
  }

  function saveInlineEntry(
    id: string,
    values: { title: string | undefined; leadsheet: InlineLeadsheet },
  ) {
    if (!canEdit || parseError) return;
    const parsed = parseSongOrEmpty(
      "",
      values.leadsheet.content,
      values.leadsheet.type,
    );
    const entry = {
      title: values.title || metadata(parsed.song).title,
      leadsheet: values.leadsheet,
    };
    if (id === NEW_ENTRY) {
      applySource(
        appendSong(source, {
          id: randomUuidV4(),
          ...entry,
        }),
      );
      return;
    }
    applySource(editSong(source, id, entry));
    loadedSongs.delete(id);
    const updated = setlist.entries.find((item) => item.id === id);
    if (updated) void ensureEntryLoaded(updated);
  }

  setContext<InlineEditing>(INLINE_EDITING, {
    get ready() {
      return !loading;
    },
    get canEdit() {
      return canEdit && !parseError;
    },
    entry: (id) => setlist.entries.find((item) => item.id === id),
    save: saveInlineEntry,
  });

  function startEditTitle() {
    if (!canEdit) return;
    titleDraft = setlist.title;
    editingTitle = true;
  }

  function commitTitleEdit() {
    editingTitle = false;
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === setlist.title || parseError) return;
    applySource(renameSetlist(source, trimmed));
  }

  function navigateHash(href: string, replaceState = false): void {
    if (href === page.url.hash) return;
    // eslint-disable-next-line svelte/no-navigation-without-resolve -- href is already resolved by the owning route
    void goto(href, { replaceState });
  }

  function updateSongHash(id: string, clearFollow = false): void {
    pendingSongHash = id;
    const base = clearFollow
      ? setAppLinkParam(page.url.hash, "follow", undefined)
      : page.url.hash;
    navigateHash(setAppLinkParam(base, "song", id));
  }

  function showList(): void {
    followPlaybackInSetlist = false;
    viewMode = "list";
    const withoutSong = setAppLinkParam(page.url.hash, "song", undefined);
    navigateHash(setAppLinkParam(withoutSong, "follow", undefined), true);
  }

  async function openSongInShell(
    id: string,
    updateHash = true,
    clearFollow = false,
  ) {
    const entry = setlist.entries.find((item) => item.id === id);
    if (!entry) return;
    activeEntryId = id;
    viewMode = "song";
    songPage = 0;
    songLoadError = "";
    transpose = 0;
    if (clearFollow) followPlaybackInSetlist = false;
    if (updateHash) updateSongHash(id, clearFollow);
    await ensureEntryLoaded(entry);
    const loaded = loadedSongs.get(entry.id);
    const meta = loaded ? metadata(loaded.song) : undefined;
    capo = entry.capo ?? capoFromInput(String(meta?.capo ?? 0)) ?? 0;
  }

  function stepSong(direction: -1 | 1) {
    if (activeEntryIndex < 0) return;
    const target = setlist.entries[activeEntryIndex + direction];
    if (target) void openSongInShell(target.id, true, true);
  }

  function changeSongPage(delta: number) {
    const next = Math.max(0, Math.min(songPageCount - 1, songPage + delta));
    songPage = next;
  }

  function handleStartSessionClick() {
    if (!canStartSession) return;
    sessionRequest = {
      local: false,
      library,
      setlist: routePath,
      title: setlist.title,
    };
  }

  function handleKeydown(event: KeyboardEvent) {
    if (onEntryRoute) return;
    if (viewMode !== "song") return;
    if (hasKeyboardModifiers(event) || hasOpenKeyboardOverlay()) return;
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
      event.preventDefault();
      stepSong(-1);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      stepSong(1);
      return;
    }
    const pageDir = pageDirectionFromKeyboardEvent(event, false);
    if (pageDir !== undefined) {
      event.preventDefault();
      changeSongPage(pageDir);
    }
  }

  function handleTouchStart(event: Event) {
    const touches = (
      event as {
        changedTouches?: ArrayLike<{ clientX: number; clientY: number }>;
      }
    ).changedTouches;
    const touch = touches?.[0];
    if (!touch) return;
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
  }

  function handleTouchEnd(event: Event) {
    const touches = (
      event as {
        changedTouches?: ArrayLike<{ clientX: number; clientY: number }>;
      }
    ).changedTouches;
    const touch = touches?.[0];
    if (!touch) return;
    const dx = touch.clientX - touchStartX;
    const dy = touch.clientY - touchStartY;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
    changeSongPage(dx < 0 ? 1 : -1);
  }

  let attemptedPreloads: Record<string, true> = {};

  $effect(() => {
    void library;
    void routePath;
    attemptedPreloads = {};
    void loadSetlist();
  });

  $effect(() => {
    if (loading || loadError) return;
    for (const entry of setlist.entries) {
      const signature = `${entry.id}\0${entrySourceKey(entry)}`;
      if (attemptedPreloads[signature]) continue;
      attemptedPreloads[signature] = true;
      void ensureEntryLoaded(entry);
    }
  });

  // Preload active entry whenever it changes
  $effect(() => {
    if (activeEntry) void ensureEntryLoaded(activeEntry);
  });

  // Deep-link songs through the hash while preserving the list as the default view.
  $effect(() => {
    const params = appLinkParams(page.url.hash);
    const requested = params.get("song");
    followPlaybackInSetlist =
      Boolean(requested) && params.get("follow") === "1";
    if (pendingSongHash) {
      if (requested === pendingSongHash) pendingSongHash = undefined;
      else return;
    }
    if (!requested) {
      if (viewMode === "song") viewMode = "list";
      return;
    }
    if (requested === activeEntryId && viewMode === "song") return;
    if (setlist.entries.some((entry) => entry.id === requested)) {
      void openSongInShell(requested, false);
    }
  });

  // When explicitly following playlist playback, advance the visible song with the queue.
  $effect(() => {
    const item = playbackState.item;
    if (
      !followPlaybackInSetlist ||
      item?.kind !== "playlist-entry" ||
      item.playlistId !== playlistId ||
      !item.entryId ||
      item.entryId === activeEntryId ||
      !setlist.entries.some((entry) => entry.id === item.entryId)
    ) {
      return;
    }
    void openSongInShell(item.entryId);
  });

  onMount(() => {
    chordNames = storedChordNameStyle();
    displayMode = songDisplayModeFromStorage(
      localStorage.getItem("musicociel.songMode"),
    );
    fontSize = songFontSizeFromStorage(
      localStorage.getItem("musicociel.fontSize"),
      defaultSongFontSize(window.innerWidth),
    );
    scoreZoom = scoreZoomFromStorage(
      localStorage.getItem("musicociel.scoreZoom"),
    );
    const syncExternalDraft = () => {
      if (isNew || !canEdit) return;
      const draft = getSetlistDraft(
        library,
        routePath,
        undefined,
        currentDraftOwner(),
      );
      if (draft && draft.draftSource !== source) {
        applySource(draft.draftSource, false);
        dirty = true;
      }
    };
    window.addEventListener(setlistDraftUpdatedEvent, syncExternalDraft);
    window.addEventListener("storage", syncExternalDraft);
    return () => {
      window.removeEventListener(setlistDraftUpdatedEvent, syncExternalDraft);
      window.removeEventListener("storage", syncExternalDraft);
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

{#if onEntryRoute}
  {@render children()}
{:else}
  <main
    class="flex h-full min-h-0 flex-col overflow-hidden bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
  >
    <PageHeader
      class="!h-auto min-h-11 gap-2 px-2.5 py-2 sm:px-4"
      start={{
        onBack: returnToLibrary,
        backHref: libraryFileParentHref(library, isNew ? pathInput : routePath),
      }}
    >
      {#if viewMode === "song" && activeEntry}
        <SongHeaderIdentity
          title={entryTitle(activeEntry)}
          song={activeSong}
          artist={activeMetadata?.artist}
          songKey={displayedSongKey}
          {capo}
          inlineSong={Boolean(activeEntry.leadsheet)}
          metadataHref={metadataOpenHref}
          onOpenMetadata={openSongMetadataDrawer}
        />

        <IconButton
          icon={ListMusic}
          label={m.backToList()}
          title={m.backToList()}
          class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
          onclick={showList}
        />
        <IconButton
          icon={Settings2}
          label={m.displaySettings()}
          class="song-topbar-settings h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
          expanded={settingsOpen}
          onclick={() => (settingsOpen = !settingsOpen)}
        />
      {:else}
        <div class="flex min-w-0 flex-1 items-center gap-2">
          {#if editingTitle}
            <form
              class="flex min-w-0 flex-1 items-center gap-1"
              onsubmit={(event) => {
                event.preventDefault();
                commitTitleEdit();
              }}
            >
              <input
                bind:value={titleDraft}
                class="min-h-9 min-w-0 flex-1 rounded-md border border-brand-500 bg-white px-2 text-sm font-semibold dark:bg-neutral-950"
                aria-label={m.listTitle()}
              />
              <IconButton
                icon={Check}
                label={m.save()}
                onclick={commitTitleEdit}
              />
              <IconButton
                icon={X}
                label={m.cancel()}
                onclick={() => (editingTitle = false)}
              />
            </form>
          {:else}
            <h1 class="truncate text-base font-bold sm:text-lg">
              {setlist.title || m.setlist()}
            </h1>
            {#if canEdit}
              <IconButton
                icon={Pencil}
                label={m.editListTitle()}
                title={m.editListTitle()}
                class="h-8 min-h-8 w-8 min-w-8 shrink-0"
                onclick={startEditTitle}
              />
            {/if}
            {#if dirty}
              <Badge variant="brand">{m.unsavedChanges()}</Badge>
            {/if}
          {/if}
        </div>

        {#if canEdit || loading || Boolean(loadError)}
          <Button
            variant="primary"
            size="sm"
            icon={Save}
            ariaLabel={m.save()}
            disabled={!canEdit ||
              !dirty ||
              loading ||
              Boolean(loadError) ||
              Boolean(parseError) ||
              saving}
            onclick={() => void save()}
          >
            <span class="hidden sm:inline">{m.save()}</span>
          </Button>
        {/if}
        {#if !isNew}
          <Button
            variant="secondary"
            size="sm"
            icon={Play}
            ariaLabel={m.startSession()}
            disabled={!canStartSession}
            onclick={handleStartSessionClick}
          >
            <span class="hidden sm:inline">{m.startSession()}</span>
          </Button>
        {/if}
      {/if}

      <MoreMenu
        editHref={viewMode === "song" ? activeEditHref : undefined}
        fileActionLabel={canEdit && !isNew ? m.delete() : undefined}
        onFileAction={canEdit && !isNew
          ? () => (deleteConfirmOpen = true)
          : undefined}
        onDisplaySettings={viewMode === "song" && activeEntry
          ? () => (settingsOpen = !settingsOpen)
          : undefined}
        displaySettingsOpen={settingsOpen}
        onDownload={!isNew ? () => (downloadOpen = true) : undefined}
        onCopyToLibrary={!isNew ? () => (copyOpen = true) : undefined}
      />
    </PageHeader>

    {#if viewMode === "song" && activeEntry && settingsOpen}
      <SetlistSongSettings
        bind:displayMode
        bind:chordNames
        bind:transpose
        bind:capo
        bind:fontSize
        bind:scoreZoom
        scoreOnly={isScoreOnlySong(activeSong)}
        sourceKey={entryDefaultKey}
        defaultCapo={entryDefaultCapo}
        onClose={() => (settingsOpen = false)}
      />
    {/if}

    <div class="relative min-h-0 flex-1 overflow-hidden">
      <StatusOverlay loadingText={m.loading()} {loading} />
      {#if !loading && loadError}
        <div class="grid place-items-center gap-3 p-6 text-center" role="alert">
          <p class="text-sm text-red-700 dark:text-red-300">{loadError}</p>
          <Button variant="secondary" onclick={() => void loadSetlist()}>
            {m.retry()}
          </Button>
        </div>
      {/if}

      {#if viewMode === "song" && activeEntry}
        <SetlistSongView
          comment={activeEntry.comment}
          song={activeSong}
          error={songLoadError}
          {displayMode}
          semitones={activeKeyShift + transpose}
          {capo}
          {chordNames}
          {fontSize}
          {scoreZoom}
          page={songPage}
          pageCount={songPageCount}
          onPageCount={(count) => (songPageCount = count)}
          scorePositions={activePlaybackPositions}
          followScorePosition={followPlaybackInSetlist &&
            playbackState.item?.entryId === activeEntryId}
          onSelectScorePosition={handleSelectPlaybackPosition}
          entryIndex={activeEntryIndex}
          entryCount={setlist.entries.length}
          onStepSong={stepSong}
          onChangePage={changeSongPage}
          onShowList={showList}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        />
      {:else if !loading && !loadError}
        <SetlistListView
          {isNew}
          {pathInput}
          {saving}
          onPathInput={handlePathInput}
          {showLinkedFilesBanner}
          onOpenFolder={openFolderForLinkedFiles}
          bind:linkFolderInput
          onLinkFolderInput={handleLinkFolderInput}
          {parseError}
          {message}
        >
          {#if !isNew}
            <div class="flex">
              <Button
                variant="primary"
                size="sm"
                icon={CirclePlay}
                disabled={!setlist.entries.length || Boolean(parseError)}
                onclick={() => playPlaylist(0)}
              >
                {m.playPlaylist()}
              </Button>
            </div>
          {/if}
          <SongListEditor
            items={listItems}
            {chordNames}
            {canEdit}
            disabled={Boolean(parseError)}
            menuIdPrefix="setlist-row-menu"
            emptyText={m.noSongsFound()}
            onSelect={(id) => void openSongInShell(id, true, true)}
            onPlayFromHere={(_id, index) => playPlaylist(index)}
            onEditOptions={(id) => void openEntryOptions(id)}
            onEditInline={editInlineSong}
            onConvertToInline={(id) => void convertToInline(id)}
            onMove={moveItem}
            onRemove={(id) => removeItem(id)}
            onAddSong={canEdit ? () => (globalSearchOpen = true) : undefined}
            onAddInlineSong={canEdit
              ? () => editInlineSong(NEW_ENTRY)
              : undefined}
          />
        </SetlistListView>
      {/if}
    </div>
  </main>

  <GlobalSearch
    showTrigger={false}
    bind:open={globalSearchOpen}
    canAddToPlan={canEdit}
    onAddToPlan={handleAddSongFromSearch}
  />

  <SongMetadataDrawer
    open={metadataOpen && Boolean(activeEntry)}
    title={activeEntry ? entryTitle(activeEntry) : ""}
    text={activeLoaded?.text}
    path={activeResolvedRef?.path}
    library={activeResolvedRef?.library}
    format={activeEntry?.leadsheet?.type}
    inlineSong={Boolean(activeEntry?.leadsheet)}
    closeHref={metadataCloseHref}
    onClose={closeSongMetadataDrawer}
  />

  <EntryOptionsDrawer
    open={Boolean(optionsEntry)}
    entryTitle={optionsEntry ? entryTitle(optionsEntry) : undefined}
    sourceKey={optionsSongMetadata?.key}
    sourceCapo={optionsSongMetadata?.capo}
    initialKey={optionsEntry?.key}
    initialCapo={optionsEntry?.capo}
    initialComment={optionsEntry?.comment}
    {chordNames}
    onClose={() => (optionsEntryId = undefined)}
    onSave={saveEntryOptions}
  />

  {#if sessionRequest}
    <NewSessionDialog
      request={sessionRequest}
      canStartRemote={canCreateRemoteSession}
      canStartLocal={canUseLocalSessions}
      onClose={() => (sessionRequest = undefined)}
    />
  {/if}

  {#if downloadOpen}
    <DownloadDialog
      {library}
      path={routePath}
      onClose={() => (downloadOpen = false)}
    />
  {/if}

  <CopyToLibraryDrawer
    open={copyOpen}
    sourceLibrary={library}
    sourcePath={routePath}
    onClose={() => (copyOpen = false)}
    onCopied={(target) => {
      message = m.copiedToLibrary({ library: target });
    }}
  />

  {#if deleteConfirmOpen}
    <ConfirmDialog
      cancelLabel={m.cancel()}
      title={m.deleteSetlist()}
      message={`${m.delete()} — ${setlist.title || routePath}`}
      confirmLabel={m.delete()}
      onConfirm={() => void deleteSetlistFile()}
      onCancel={() => (deleteConfirmOpen = false)}
    />
  {/if}
{/if}
