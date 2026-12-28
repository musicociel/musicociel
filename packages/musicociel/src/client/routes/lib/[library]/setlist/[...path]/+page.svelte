<script lang="ts">
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { installUnsavedGuard } from "../../../../unsaved-guard.js";
  import {
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    FileCode2,
    FolderOpen,
    ListMusic,
    Pencil,
    Play,
    Save,
    Settings2,
    X,
  } from "@lucide/svelte";
  import { metadata, type ChordProSong } from "@musicociel/chordpro";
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
  import {
    loadApiConfig,
    hasLibraryRight,
    principalKey,
    type ApiConfig,
  } from "#lib/api";
  import { capoFromInput } from "#lib/capo";
  import {
    buildSetlistEntryForSong,
    clearCurrentSetlist,
    clearSetlistDraft,
    getSetlistDraft,
    saveSetlistDraft,
    setCurrentSetlist,
    setlistDraftUpdatedEvent,
  } from "#lib/current-list";
  import { showCurrentSessionToast } from "#lib/current-session";
  import type { GlobalSearchSong } from "#lib/global-search";
  import {
    isLocalLibraryId,
    localRepositories,
    supportsDirectoryPicker,
  } from "#lib/local-repositories";
  import { downloadLibraryFile } from "#lib/library-transfer";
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
    chordNameStyleFromStorage,
    clampKeyTranspose,
    defaultSongFontSize,
    displayedSongKey as displayedKeyForChords,
    effectiveSourceKey,
    keyTransposition,
    notationForChordNameStyle,
    songFontSizeFromStorage,
    type ChordNameStyle,
  } from "#lib/song-layout";
  import {
    RepositoryAccessError,
    RepositoryConflictError,
  } from "@musicociel/repository";
  import EntryOptionsDrawer from "#lib/EntryOptionsDrawer.svelte";
  import GlobalSearch from "#lib/GlobalSearch.svelte";
  import HeaderStart from "#lib/HeaderStart.svelte";
  import InlineSongEditorDrawer from "#lib/InlineSongEditorDrawer.svelte";
  import SongControls from "#lib/SongControls.svelte";
  import SongHeaderSubline from "#lib/SongHeaderSubline.svelte";
  import SongListEditor, {
    type SongListItem,
  } from "#lib/SongListEditor.svelte";
  import SongText from "#lib/SongText.svelte";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";
  import CopyToLibraryDrawer from "#lib/ui/CopyToLibraryDrawer.svelte";
  import Drawer from "#lib/ui/Drawer.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import StatusOverlay from "#lib/ui/StatusOverlay.svelte";

  const library = $derived(page.params.library ?? "");
  const routePath = $derived(page.params.path ?? "");
  const isNew = $derived(routePath === "new");
  const isLocalLib = $derived(isLocalLibraryId(library));

  let apiConfig = $state<ApiConfig>();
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
  let globalSearchOpen = $state(false);

  // Title editing
  let editingTitle = $state(false);
  let titleDraft = $state("");

  // Entry options & inline editor drawers
  let optionsEntryId = $state<string | undefined>(undefined);
  let inlineEditorEntryId = $state<string | undefined>(undefined);

  // Unified viewer/editor shell state
  let viewMode = $state<"list" | "song">("list");
  let activeEntryId = $state<string | undefined>(undefined);
  let settingsOpen = $state(false);
  let showChords = $state(true);
  let chordNames = $state<ChordNameStyle>("source");
  let transpose = $state(0);
  let capo = $state(0);
  let fontSize = $state(24);
  let songPage = $state(0);
  let songPageCount = $state(1);

  // Loaded songs cache (keyed by entry source signature)
  let loadedSongs = new SvelteMap<
    string,
    { sourceKey: string; song: ChordProSong; text: string }
  >();
  let loadingSongIds = new SvelteMap<string, string>();
  let songLoadError = $state("");

  // Touch swipe for song view
  let touchStartX = 0;
  let touchStartY = 0;

  let skipUnsavedGuard = false;
  let skipNextLoadForPath = "";
  installUnsavedGuard(
    () => dirty && !saving,
    m.confirmLeaveEditor(),
    () => skipUnsavedGuard,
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

  // Start session menu
  let startSessionMenuOpen = $state(false);

  const referencePath = $derived(isNew ? pathInput : routePath);

  const canCreateRemoteSession = $derived(
    Boolean(
      !isLocalLib &&
      (apiConfig?.superuser ||
        apiConfig?.rights.server.includes("createSessions")),
    ),
  );
  const canStartSession = $derived(
    canStartSetlistSession(isNew, dirty, parseError),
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
      (isLocalLibraryId(activeResolvedRef.library) ||
        apiConfig?.superuser ||
        apiConfig?.rights.server.includes("edit") ||
        hasLibraryRight(
          apiConfig?.rights.libraries,
          activeResolvedRef.library,
          "edit",
        )),
    ),
  );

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

  const inlineEditorEntry = $derived(
    inlineEditorEntryId
      ? setlist.entries.find((entry) => entry.id === inlineEditorEntryId)
      : undefined,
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
      return ref.library !== library ? ref.library : undefined;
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
    if (loadingSongIds.get(entry.id) === key) return;
    loadingSongIds.set(entry.id, key);
    try {
      const target = resolveSetlistReference(
        library,
        referencePath,
        entry.extends,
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
      if (loadingSongIds.get(entry.id) === key) {
        loadingSongIds.delete(entry.id);
      }
    }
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
            apiConfig?.rights.server.includes("edit") ||
            hasLibraryRight(apiConfig?.rights.libraries, library, "edit"),
          );

      if (isNew) {
        const files = await backend.list().catch(() => []);
        const paths = files.map((f) => f.path);
        const today = new Date().toISOString().slice(0, 10);
        let counter = 1;
        let candidate = `setlists/${today}-${counter}.musicociel`;
        while (paths.includes(candidate)) {
          counter += 1;
          candidate = `setlists/${today}-${counter}.musicociel`;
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

  function addNewInlineSong() {
    if (!canEdit || parseError) return;
    const id = `inline-${Date.now().toString(36)}`;
    const next = appendSong(source, {
      id,
      title: m.newInlineSongTitle(),
      leadsheet: {
        type: "chordpro",
        content: `{title: ${m.newInlineSongTitle()}}\n\n`,
      },
    });
    applySource(next);
    inlineEditorEntryId = id;
  }

  function moveItem(id: string, direction: -1 | 1, index: number) {
    if (!canEdit || parseError) return;
    const target = index + direction;
    if (target < 0 || target >= setlist.entries.length) return;
    applySource(reorderSong(source, id, target));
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

  function saveInlineEntry(values: {
    title: string | undefined;
    leadsheet: InlineLeadsheet;
  }) {
    if (!inlineEditorEntryId || !canEdit || parseError) return;
    const parsed = parseSongOrEmpty(
      "",
      values.leadsheet.content,
      values.leadsheet.type,
    );
    const derivedTitle = values.title || metadata(parsed.song).title;
    applySource(
      editSong(source, inlineEditorEntryId, {
        title: derivedTitle,
        leadsheet: values.leadsheet,
      }),
    );
    loadedSongs.delete(inlineEditorEntryId);
    const updated = setlist.entries.find((e) => e.id === inlineEditorEntryId);
    if (updated) void ensureEntryLoaded(updated);
    inlineEditorEntryId = undefined;
  }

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

  async function openSongInShell(id: string) {
    const entry = setlist.entries.find((item) => item.id === id);
    if (!entry) return;
    activeEntryId = id;
    viewMode = "song";
    songPage = 0;
    songLoadError = "";
    transpose = 0;
    await ensureEntryLoaded(entry);
    const loaded = loadedSongs.get(entry.id);
    const meta = loaded ? metadata(loaded.song) : undefined;
    capo = entry.capo ?? capoFromInput(String(meta?.capo ?? 0)) ?? 0;
  }

  function stepSong(direction: -1 | 1) {
    if (activeEntryIndex < 0) return;
    const target = setlist.entries[activeEntryIndex + direction];
    if (target) void openSongInShell(target.id);
  }

  function changeSongPage(delta: number) {
    const next = Math.max(0, Math.min(songPageCount - 1, songPage + delta));
    songPage = next;
  }

  function openSession(local: boolean) {
    startSessionMenuOpen = false;
    if (!canStartSession) return;
    const params = new URLSearchParams({
      library,
      setlist: routePath,
      ...(local ? { local: "1" } : {}),
    });
    void goto(
      resolve(`/session/new?${params.toString()}` as `session/${string}`),
    );
  }

  function handleStartSessionClick() {
    if (!canStartSession) return;
    if (canCreateRemoteSession) {
      startSessionMenuOpen = !startSessionMenuOpen;
    } else {
      openSession(true);
    }
  }

  async function handleDownloadSetlist() {
    if (isNew) return;
    try {
      await downloadLibraryFile(library, routePath);
    } catch {
      message = m.error();
    }
  }

  function handleKeydown(event: KeyboardEvent) {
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

  onMount(() => {
    chordNames = chordNameStyleFromStorage(
      localStorage.getItem("musicociel.chordNames"),
    );
    showChords = localStorage.getItem("musicociel.songMode") !== "lyrics";
    fontSize = songFontSizeFromStorage(
      localStorage.getItem("musicociel.fontSize"),
      defaultSongFontSize(window.innerWidth),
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

<main
  class="flex h-dvh min-h-0 flex-col overflow-hidden bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
>
  <header
    class="flex shrink-0 items-center gap-2 border-b border-neutral-200 bg-white px-2.5 py-2 dark:border-neutral-800 dark:bg-neutral-900 sm:px-4"
  >
    <HeaderStart />

    {#if viewMode === "song" && activeEntry}
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <div class="min-w-0 flex-1">
          <div class="flex min-w-0 items-center gap-1.5">
            <h1 class="truncate text-base font-bold sm:text-lg">
              {entryTitle(activeEntry)}
            </h1>
            {#if activeEntry.leadsheet}
              <Badge variant="brand">
                <span class="inline-flex items-center gap-1">
                  <FileCode2 size={11} aria-hidden="true" />
                  {m.inlineSong()}
                </span>
              </Badge>
            {/if}
          </div>
          <SongHeaderSubline
            song={activeSong}
            artist={activeMetadata?.artist}
            extra={[
              displayedSongKey ? `${m.key()} ${displayedSongKey}` : "",
              capo ? `${m.capo()} ${capo}` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        </div>
      </div>

      {#if canEdit && activeEntry.leadsheet}
        <IconButton
          icon={Pencil}
          label={m.editInlineSong()}
          title={m.editInlineSong()}
          class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
          onclick={() => (inlineEditorEntryId = activeEntry.id)}
        />
      {/if}
      <IconButton
        icon={ListMusic}
        label={m.backToList()}
        title={m.backToList()}
        class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
        onclick={() => (viewMode = "list")}
      />
      <IconButton
        icon={Settings2}
        label={m.settings()}
        class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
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
      fileActionLabel={canEdit && !isNew ? m.delete() : undefined}
      onFileAction={canEdit && !isNew
        ? () => (deleteConfirmOpen = true)
        : undefined}
      onDownload={!isNew ? () => void handleDownloadSetlist() : undefined}
      onCopyToLibrary={!isNew ? () => (copyOpen = true) : undefined}
    />
  </header>

  {#if viewMode === "song" && activeEntry && settingsOpen}
    <div
      class="shrink-0 border-b border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900"
    >
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0 flex-1">
          <SongControls
            {showChords}
            {chordNames}
            sourceKey={entryDefaultKey}
            semitones={transpose}
            {capo}
            defaultCapo={entryDefaultCapo}
            {fontSize}
            keyResetLabel={m.resetSongKey()}
            capoResetLabel={m.resetSongCapo()}
            editHref={canEditActiveLibrarySong && activeResolvedRef
              ? `/lib/${encodeURIComponent(activeResolvedRef.library)}/edit/${activeResolvedRef.path.split("/").map(encodeURIComponent).join("/")}`
              : undefined}
            onModeChange={(value) => {
              showChords = value;
              localStorage.setItem(
                "musicociel.songMode",
                value ? "chords" : "lyrics",
              );
            }}
            onChordNamesChange={(value) => {
              chordNames = value;
              localStorage.setItem("musicociel.chordNames", value);
            }}
            onTransposeChange={(value) =>
              (transpose = clampKeyTranspose(value))}
            onTransposeReset={() => (transpose = 0)}
            onCapoChange={(value) => (capo = capoFromInput(String(value)) ?? 0)}
            onCapoReset={() => (capo = entryDefaultCapo)}
            onFontSizeChange={(value) => {
              fontSize = songFontSizeFromStorage(
                String(value),
                defaultSongFontSize(window.innerWidth),
              );
              localStorage.setItem("musicociel.fontSize", String(fontSize));
            }}
          />
        </div>
        <IconButton
          icon={X}
          label={m.hideDisplaySettings()}
          class="h-8 min-h-8 w-8 min-w-8 shrink-0"
          onclick={() => (settingsOpen = false)}
        />
      </div>
    </div>
  {/if}

  <div class="relative min-h-0 flex-1 overflow-hidden">
    <StatusOverlay {loading} />
    {#if !loading && loadError}
      <div class="grid place-items-center gap-3 p-6 text-center" role="alert">
        <p class="text-sm text-red-700 dark:text-red-300">{loadError}</p>
        <Button variant="secondary" onclick={() => void loadSetlist()}>
          {m.retry()}
        </Button>
      </div>
    {/if}

    {#if viewMode === "song" && activeEntry}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="flex h-full min-h-0 flex-col"
        ontouchstart={handleTouchStart}
        ontouchend={handleTouchEnd}
      >
        <div class="relative min-h-0 flex-1 overflow-hidden">
          {#if activeEntry.comment}
            <div
              class="border-b border-amber-200 bg-amber-50/80 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
            >
              {activeEntry.comment}
            </div>
          {/if}
          {#if activeSong}
            <SongText
              song={activeSong}
              {showChords}
              semitones={activeKeyShift + transpose}
              {capo}
              displayNotation={notationForChordNameStyle(chordNames)}
              {fontSize}
              page={songPage}
              onPageCount={(count) => (songPageCount = count)}
            />
          {:else if songLoadError}
            <p class="p-6 text-center text-sm text-red-700 dark:text-red-300">
              {songLoadError}
            </p>
          {/if}
        </div>

        <footer
          class="flex shrink-0 items-center justify-between gap-2 border-t border-neutral-200 bg-white px-3 py-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div class="flex items-center gap-1">
            <IconButton
              icon={ChevronUp}
              label={m.previousSong()}
              disabled={activeEntryIndex <= 0}
              onclick={() => stepSong(-1)}
            />
            <span class="min-w-12 text-center text-xs font-medium tabular-nums">
              {activeEntryIndex + 1} / {setlist.entries.length}
            </span>
            <IconButton
              icon={ChevronDown}
              label={m.nextSong()}
              disabled={activeEntryIndex < 0 ||
                activeEntryIndex >= setlist.entries.length - 1}
              onclick={() => stepSong(1)}
            />
          </div>

          {#if songPageCount > 1}
            <div class="flex items-center gap-1">
              <IconButton
                icon={ChevronLeft}
                label={m.previousPage()}
                disabled={songPage <= 0}
                onclick={() => changeSongPage(-1)}
              />
              <span class="min-w-10 text-center text-xs tabular-nums">
                {songPage + 1} / {songPageCount}
              </span>
              <IconButton
                icon={ChevronRight}
                label={m.nextPage()}
                disabled={songPage >= songPageCount - 1}
                onclick={() => changeSongPage(1)}
              />
            </div>
          {/if}

          <Button
            variant="secondary"
            icon={ListMusic}
            onclick={() => (viewMode = "list")}
          >
            {m.backToList()}
          </Button>
        </footer>
      </div>
    {:else if !loading && !loadError}
      <div class="h-full overflow-y-auto px-3 py-4 sm:px-6">
        <div class="mx-auto grid max-w-2xl gap-4">
          {#if isNew}
            <label class="grid gap-1">
              <span
                class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
              >
                {m.path()}
              </span>
              <input
                type="text"
                value={pathInput}
                disabled={saving}
                oninput={(event) =>
                  handlePathInput(
                    (event.currentTarget as HTMLInputElement).value,
                  )}
                placeholder={m.setlistPath()}
                class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 focus:border-brand-600 focus:outline-none disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus:border-brand-400"
              />
            </label>
          {/if}

          {#if showLinkedFilesBanner}
            <div
              class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-100"
            >
              <p class="min-w-0 flex-1">{m.linkedFilesMissingHint()}</p>
              <Button
                variant="secondary"
                size="sm"
                icon={FolderOpen}
                onclick={openFolderForLinkedFiles}
              >
                {m.openFolderForLinkedFiles()}
              </Button>
              <input
                bind:this={linkFolderInput}
                type="file"
                webkitdirectory
                class="hidden"
                onchange={handleLinkFolderInput}
              />
            </div>
          {/if}

          {#if parseError}
            <p
              class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300"
              role="alert"
            >
              {parseError}
            </p>
          {/if}

          {#if message}
            <p
              class="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200"
              role="status"
            >
              {message}
            </p>
          {/if}

          <SongListEditor
            items={listItems}
            {chordNames}
            {canEdit}
            disabled={Boolean(parseError)}
            menuIdPrefix="setlist-row-menu"
            emptyText={m.noSongsFound()}
            onSelect={(id) => void openSongInShell(id)}
            onEditOptions={(id) => void openEntryOptions(id)}
            onEditInline={(id) => (inlineEditorEntryId = id)}
            onMove={(id, direction, index) => moveItem(id, direction, index)}
            onRemove={(id) => removeItem(id)}
            onAddSong={canEdit ? () => (globalSearchOpen = true) : undefined}
            onAddInlineSong={canEdit ? addNewInlineSong : undefined}
          />
        </div>
      </div>
    {/if}
  </div>
</main>

<GlobalSearch
  showTrigger={false}
  bind:open={globalSearchOpen}
  canAddToPlan={canEdit}
  onAddToPlan={handleAddSongFromSearch}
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

<InlineSongEditorDrawer
  open={Boolean(inlineEditorEntry)}
  initialTitle={inlineEditorEntry?.title}
  initialLeadsheet={inlineEditorEntry?.leadsheet}
  onClose={() => (inlineEditorEntryId = undefined)}
  onSave={saveInlineEntry}
/>

<Drawer
  open={startSessionMenuOpen}
  title={m.startSession()}
  onClose={() => (startSessionMenuOpen = false)}
>
  <div class="grid gap-2">
    <Button variant="primary" icon={Play} onclick={() => openSession(false)}>
      {m.remoteSession()}
    </Button>
    <Button variant="secondary" icon={Play} onclick={() => openSession(true)}>
      {m.localSession()}
    </Button>
  </div>
</Drawer>

<CopyToLibraryDrawer
  open={copyOpen}
  sourceLibrary={library}
  sourcePath={routePath}
  onClose={() => (copyOpen = false)}
  onCopied={(target) => {
    message = m.copiedToLibrary({ library: target });
  }}
/>

<Drawer
  open={deleteConfirmOpen}
  title={m.deleteSetlist()}
  onClose={() => (deleteConfirmOpen = false)}
>
  <div class="grid gap-4">
    <p class="text-sm text-neutral-700 dark:text-neutral-300">
      {m.delete()} — {setlist.title || routePath}
    </p>
    <div class="flex justify-end gap-2">
      <Button variant="secondary" onclick={() => (deleteConfirmOpen = false)}>
        {m.cancel()}
      </Button>
      <Button variant="danger" onclick={() => void deleteSetlistFile()}>
        {m.delete()}
      </Button>
    </div>
  </div>
</Drawer>
