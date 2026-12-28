<script lang="ts">
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { getContext, onDestroy, untrack } from "svelte";
  import { resolveReference } from "@musicociel/format";
  import type { Setlist, SetlistEntry } from "@musicociel/format";
  import {
    authHeaders,
    appBaseUrl,
    appLink,
    browserFetch,
    commitFromWriteResponse,
    getLibraries,
    hasLibraryRight,
    libraryFileUrl,
    loadApiConfig,
    loadUiConfig,
    putNewLibraryFile,
  } from "#lib/api";
  import {
    APP_HEADER_CONTEXT,
    type AppHeaderAction,
    type AppHeaderContext,
  } from "#lib/app-header";
  import {
    readLibraryCache,
    scanRepository,
    syncLibraryPublication,
  } from "#lib/library";
  import {
    OPENED_FILES_LIBRARY_ID,
    isLocalLibraryId,
    localRepositories,
    supportsDirectoryPicker,
  } from "#lib/local-repositories";
  import {
    ArrowDown,
    ArrowUp,
    FolderOpen,
    MessageSquare,
    Play,
    Plus,
    RefreshCw,
    Save,
    Trash2,
  } from "@lucide/svelte";
  import { downloadLibraryFile } from "#lib/library-transfer";
  import CopyToLibraryDrawer from "#lib/ui/CopyToLibraryDrawer.svelte";
  import { labelValue } from "#lib/label-value";
  import * as m from "#lib/paraglide/messages.js";
  import Button from "#lib/ui/Button.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import StatusOverlay from "#lib/ui/StatusOverlay.svelte";
  import SongPicker from "#lib/ui/SongPicker.svelte";
  import DeleteFileMenu from "#lib/ui/DeleteFileMenu.svelte";
  import {
    appendSong,
    canStartSetlistSession,
    deleteSong,
    editSong,
    InvalidSetlistCapoError,
    newSetlistPath,
    normalizeSetlistPath,
    parseSetlistDraft,
    referenceForSong,
    relocateSetlistReferences,
    reorderSong,
  } from "#lib/setlist";
  import { BrowserPublicationStore } from "#lib/storage";
  import { cacheOnlineSetlistContent } from "#lib/setlist-loading";
  import { installUnsavedGuard } from "../../../../unsaved-guard.js";

  const library = $derived(page.params.library ?? "");
  const routePath = $derived(page.params.path ?? "new");
  const creating = $derived(routePath === "new");
  const appHeader = getContext<AppHeaderContext>(APP_HEADER_CONTEXT);
  const initial = `format: musicociel/1\ntype: setlist\ntitle: ${m.newSetlist()}\nentries: []\n`;
  let path = $state("");
  let referencePath = $state("");
  let source = $state(initial);
  let setlist = $state<Setlist>(parseSetlistDraft(initial));
  let songs = $state<
    Array<{
      path: string;
      title: string;
      artist?: string;
      key?: string;
      metadataTitle?: string;
    }>
  >([]);
  let selectedSong = $state("");
  let openCommentEntry = $state("");
  let baseCommit = $state("");
  let canEdit = $state(false);
  let canCreateSession = $state(false);
  let canUseLocalSessions = $state(false);
  let loading = $state(true);
  let saving = $state(false);
  let existingLoaded = $state(false);
  let existingLoadFailed = $state(false);
  let message = $state("");
  let dirty = $state(false);
  let parseError = $state("");
  let pathError = $state("");
  let loadGeneration = 0;
  let preserveRouteKey = "";
  let saveNavigation = false;
  const canStartSession = $derived(
    !loading &&
      (canCreateSession || canUseLocalSessions) &&
      canStartSetlistSession(creating, dirty, parseError || pathError),
  );
  const saveDisabled = $derived(
    saving ||
      loading ||
      existingLoadFailed ||
      (!creating && !existingLoaded) ||
      Boolean(parseError || pathError) ||
      (!isLocalLibraryId(library) && !baseCommit) ||
      !path.trim(),
  );
  const songPickerOptions = $derived(
    songs.map((song) => ({
      value: song.path,
      title: song.title,
      ...(song.artist ? { artist: song.artist } : {}),
      ...(song.key ? { key: song.key } : {}),
    })),
  );

  installUnsavedGuard(
    () => dirty,
    m.confirmLeaveEditor(),
    () => saveNavigation,
  );

  function safeResolve(ref: string): string | undefined {
    try {
      return resolveReference(path, ref);
    } catch {
      return undefined;
    }
  }

  const setlistRows = $derived(
    setlist.entries.map((entry, index) => {
      const songPath = safeResolve(entry.extends);
      return {
        entry,
        index,
        songPath,
        song: songPath
          ? songs.find((item) => item.path === songPath)
          : undefined,
      };
    }),
  );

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
            : String(cause);
    }
    if (markDirty) dirty = true;
  }

  function routeKeyFor(libraryName: string, pathName: string): string {
    return `${libraryName}\u0000${pathName}`;
  }

  function resetForRoute() {
    path = "";
    referencePath = "";
    source = initial;
    setlist = parseSetlistDraft(initial);
    songs = [];
    selectedSong = "";
    openCommentEntry = "";
    baseCommit = "";
    canEdit = false;
    canCreateSession = false;
    canUseLocalSessions = false;
    loading = true;
    existingLoaded = false;
    existingLoadFailed = false;
    message = "";
    dirty = false;
    parseError = "";
    pathError = "";
  }

  async function load(currentLibrary: string, currentRoutePath: string) {
    const generation = ++loadGeneration;
    const isCurrent = () => generation === loadGeneration;
    const loadCreating = currentRoutePath === "new";
    loading = true;
    if (isLocalLibraryId(currentLibrary)) {
      try {
        path = loadCreating ? "" : normalizeSetlistPath(currentRoutePath);
        referencePath = path;
        existingLoaded = loadCreating;
        existingLoadFailed = false;
        await localRepositories.init();
        if (!isCurrent()) return;
        const backend = localRepositories.get(currentLibrary);
        if (!backend) {
          existingLoadFailed = true;
          message = m.setlistLoadFailed();
          return;
        }
        canEdit = backend.access === "write" || backend.kind === "local-files";
        canCreateSession = false;
        const config = await loadApiConfig().catch(() => undefined);
        if (!isCurrent()) return;
        canUseLocalSessions = config?.features.localSessions ?? true;
        if (!loadCreating) {
          try {
            const loadedSource = await backend.readText(path);
            if (!isCurrent()) return;
            applySource(loadedSource, false);
            existingLoaded = true;
            existingLoadFailed = false;
          } catch {
            if (!isCurrent()) return;
            existingLoadFailed = true;
            message = m.setlistLoadFailed();
          }
        }
        const scanned = await scanRepository(backend);
        if (!isCurrent()) return;
        songs = scanned.songs;
      } finally {
        if (isCurrent()) loading = false;
      }
      return;
    }
    const store = new BrowserPublicationStore(currentLibrary);
    try {
      path = loadCreating ? "" : normalizeSetlistPath(currentRoutePath);
      referencePath = path;
      existingLoaded = loadCreating;
      existingLoadFailed = false;
      const cachedFile = loadCreating
        ? undefined
        : await store.get(path).catch(() => undefined);
      if (!isCurrent()) return;
      if (cachedFile) {
        applySource(new TextDecoder().decode(cachedFile.bytes), false);
        existingLoaded = true;
      }
      await loadUiConfig();
      const configPromise = loadApiConfig().catch(() => undefined);
      const librariesPromise = getLibraries().catch(() => undefined);
      const filePromise = loadCreating
        ? Promise.resolve(undefined)
        : fetch(libraryFileUrl(currentLibrary, path)).catch(() => undefined);
      const [config, libraries, response] = await Promise.all([
        configPromise,
        librariesPromise,
        filePromise,
      ]);
      if (!isCurrent()) return;
      canEdit = Boolean(
        config?.superuser ||
        config?.rights.server.includes("edit") ||
        hasLibraryRight(config?.rights.libraries, currentLibrary, "edit"),
      );
      canCreateSession = Boolean(
        config?.features.sessions &&
        (config.superuser || config.rights.server.includes("createSessions")),
      );
      canUseLocalSessions = config?.features.localSessions ?? true;
      const loadedBaseCommit =
        libraries?.find((item) => item.name === currentLibrary)?.head ??
        (await store.getMeta("head").catch(() => undefined)) ??
        "";
      if (!isCurrent()) return;
      baseCommit = loadedBaseCommit;
      if (!loadCreating) {
        if (response?.ok) {
          const loadedSource = await response.text();
          if (!isCurrent()) return;
          applySource(loadedSource, false);
          existingLoaded = true;
          existingLoadFailed = false;
        } else {
          existingLoadFailed = true;
          message = m.setlistLoadFailed();
        }
      }
      try {
        await syncLibraryPublication(
          {
            name: currentLibrary,
            ...(baseCommit ? { head: baseCommit } : {}),
          },
          store,
          location.origin,
          browserFetch,
        );
      } catch (cause) {
        if (!isCurrent()) return;
        console.error(`Could not sync library "${currentLibrary}"`, cause);
        message = m.syncFailed({
          message: cause instanceof Error ? cause.message : String(cause),
        });
      }
      if (!isCurrent()) return;
      const cachedLibrary = await readLibraryCache(store);
      if (!isCurrent()) return;
      songs = cachedLibrary.songs;
      if (loadCreating) {
        path = newSetlistPath(await store.list());
        if (!isCurrent()) return;
        referencePath = path;
        dirty = true;
      }
      if (canEdit && !baseCommit) throw new Error(m.error());
    } catch {
      if (!isCurrent()) return;
      if (!loadCreating) {
        existingLoadFailed = true;
        message = m.setlistLoadFailed();
      } else {
        message = m.error();
      }
    } finally {
      await store.close().catch(() => {});
      if (isCurrent()) loading = false;
    }
  }

  function addSelectedSong() {
    if (parseError) return;
    const song = songs.find((item) => item.path === selectedSong);
    if (!song) return;
    applySource(
      appendSong(source, {
        extends: referenceForSong(referencePath, song.path),
        ...(song.metadataTitle ? { title: song.metadataTitle } : {}),
      }),
    );
    selectedSong = "";
  }

  function remove(id: string) {
    if (parseError) return;
    applySource(deleteSong(source, id));
  }

  function move(id: string, index: number) {
    if (parseError) return;
    applySource(reorderSong(source, id, index));
  }

  function toggleComment(entryId: string) {
    openCommentEntry = openCommentEntry === entryId ? "" : entryId;
  }

  function update(
    id: string,
    field: "key" | "capo" | "comment",
    value: string,
  ) {
    const updates: Partial<Omit<SetlistEntry, "id">> =
      field === "capo"
        ? { capo: value === "" ? undefined : Number(value) }
        : { [field]: value === "" ? undefined : value };
    try {
      applySource(editSong(source, id, updates));
    } catch (cause) {
      parseError =
        cause instanceof InvalidSetlistCapoError
          ? m.invalidCapo()
          : cause instanceof Error
            ? cause.message
            : String(cause);
    }
  }

  function changeSetlistPath(value: string) {
    if (saving || value === path) return;
    dirty = true;
    pathError = "";
    let nextPath: string;
    try {
      nextPath = normalizeSetlistPath(value);
    } catch {
      path = value;
      pathError = m.invalidSetlistPath();
      return;
    }
    path = nextPath;
    if (!nextPath.trim()) return;
    try {
      const relocated = relocateSetlistReferences(
        source,
        referencePath,
        nextPath,
      );
      applySource(relocated, false);
      referencePath = nextPath;
    } catch (cause) {
      pathError = cause instanceof Error ? cause.message : String(cause);
    }
  }

  async function reload() {
    try {
      const response = await fetch(libraryFileUrl(library, path));
      if (!response.ok) throw new Error(m.error());
      applySource(await response.text(), false);
      const libraries = await getLibraries();
      baseCommit = libraries.find((item) => item.name === library)?.head ?? "";
      referencePath = path;
      dirty = false;
      message = "";
    } catch {
      message = m.error();
    }
  }

  async function retryLoad() {
    if (creating) return;
    loading = true;
    message = "";
    try {
      const retryPath = normalizeSetlistPath(routePath);
      const response = await fetch(libraryFileUrl(library, retryPath));
      if (!response.ok) throw new Error(m.setlistLoadFailed());
      const [text, libraries] = await Promise.all([
        response.text(),
        getLibraries(),
      ]);
      const nextBaseCommit =
        libraries.find((item) => item.name === library)?.head ?? "";
      if (canEdit && !nextBaseCommit) throw new Error(m.setlistLoadFailed());
      applySource(text, false);
      path = retryPath;
      referencePath = retryPath;
      baseCommit = nextBaseCommit;
      dirty = false;
      existingLoaded = true;
      existingLoadFailed = false;
    } catch {
      existingLoaded = false;
      existingLoadFailed = true;
      message = m.setlistLoadFailed();
    } finally {
      loading = false;
    }
  }

  async function save() {
    if (saveDisabled || parseError || pathError) return;
    saving = true;
    try {
      await saveSetlist();
    } finally {
      saving = false;
    }
  }

  async function saveSetlist() {
    message = "";
    if (parseError || pathError) return;
    if (!path.trim()) {
      message = m.enterPath();
      return;
    }
    let sentPath: string;
    try {
      sentPath = normalizeSetlistPath(path);
    } catch {
      pathError = m.invalidSetlistPath();
      return;
    }
    const sentSource = source;
    path = sentPath;
    if (isLocalLibraryId(library)) {
      try {
        await localRepositories.init();
        const backend = localRepositories.get(library);
        if (!backend) {
          message = m.saveError();
          return;
        }
        if (creating && (await backend.exists(sentPath))) {
          message = m.fileAlreadyExists();
          return;
        }
        await backend.write([{ path: sentPath, content: sentSource }]);
        const wasCreating = creating;
        if (
          backend.kind === "local-files" &&
          !localRepositories.getOpenedFilesRepository().hasFileHandle(sentPath)
        ) {
          message = m.savedAsDownload();
        }
        if (wasCreating) {
          path = sentPath;
          referencePath = sentPath;
          existingLoaded = true;
          existingLoadFailed = false;
          preserveRouteKey = routeKeyFor(library, sentPath);
          saveNavigation = true;
          try {
            await goto(
              resolve("/lib/[library]/setlist/[...path]", {
                library,
                path: sentPath,
              }),
              { replaceState: true },
            );
          } finally {
            saveNavigation = false;
          }
        }
        if (source !== sentSource || path !== sentPath) {
          dirty = true;
          return;
        }
        dirty = false;
      } catch {
        message = m.saveError();
      }
      return;
    }
    let response: Response;
    try {
      const init = {
        headers: authHeaders({
          "Content-Type": "text/plain; charset=utf-8",
          "X-Base-Commit": baseCommit,
        }),
        body: sentSource,
      };
      if (creating) {
        const result = await putNewLibraryFile(library, sentPath, init);
        if (result.exists) {
          message = m.fileAlreadyExists();
          return;
        }
        response = result.response;
      } else {
        response = await fetch(libraryFileUrl(library, sentPath), {
          ...init,
          method: "PUT",
        });
      }
    } catch {
      message = m.saveError();
      return;
    }
    if (response.status === 409) {
      const result = (await response.json()) as { error?: string };
      message =
        result.error === "dirty"
          ? m.dirty()
          : result.error === "ignored"
            ? m.ignored()
            : m.conflict();
      return;
    }
    if (response.status === 403) {
      const result = (await response.json()) as { error?: string };
      message = result.error === "protected" ? m.protected() : m.forbidden();
      return;
    }
    if (!response.ok) {
      message = m.saveError();
      return;
    }
    const wasCreating = creating;
    const saveGeneration = loadGeneration;
    try {
      baseCommit = await commitFromWriteResponse(response);
    } catch {
      message = m.saveError();
      return;
    }
    if (saveGeneration !== loadGeneration) return;
    dirty = source !== sentSource || path !== sentPath;
    await cacheOnlineSetlistContent(
      new BrowserPublicationStore(library),
      sentPath,
      new TextEncoder().encode(sentSource),
      baseCommit,
    ).catch(() => undefined);
    if (saveGeneration !== loadGeneration) return;
    if (wasCreating) {
      path = sentPath;
      referencePath = sentPath;
      existingLoaded = true;
      existingLoadFailed = false;
      preserveRouteKey = routeKeyFor(library, sentPath);
      saveNavigation = true;
      try {
        await goto(
          resolve("/lib/[library]/setlist/[...path]", {
            library,
            path: sentPath,
          }),
          { replaceState: true },
        );
      } finally {
        saveNavigation = false;
      }
    }
    if (saveGeneration !== loadGeneration) return;
    dirty = source !== sentSource || path !== sentPath;
  }

  function openSession(local = false) {
    const base = appBaseUrl();
    const target = appLink(
      base,
      local ? "/session/local:new" : "/session/new",
      {
        library,
        setlist: path,
      },
    );
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    void goto(target);
  }

  let copyOpen = $state(false);
  let linkFolderInput: HTMLInputElement | undefined = $state();
  const hasUnresolvedLocalLinks = $derived(
    !loading &&
      !creating &&
      library === OPENED_FILES_LIBRARY_ID &&
      setlistRows.some((row) => !row.song),
  );

  async function navigateToSetlistInFolder(folderId: string) {
    const backend = localRepositories.get(folderId);
    if (!backend) return;
    const entries = await backend.list();
    const fileName = path.split("/").pop() ?? path;
    const match =
      entries.find((entry) => entry.path === path) ??
      entries.find(
        (entry) =>
          entry.path === fileName || entry.path.endsWith(`/${fileName}`),
      );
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

  async function handleDownloadSetlist() {
    if (!path || creating) return;
    try {
      await downloadLibraryFile(library, path);
    } catch {
      message = m.error();
    }
  }

  $effect(() => {
    appHeader.setTitle(setlist.title);
    const actions: AppHeaderAction[] = [];
    if (canCreateSession || canUseLocalSessions)
      actions.push({
        icon: Play,
        label: m.startSession(),
        variant: "secondary",
        disabled: !canStartSession,
        title: canStartSession ? m.startSession() : m.saveSetlistFirst(),
        ...(canCreateSession && canUseLocalSessions
          ? {
              menuItems: [
                {
                  label: m.remoteSession(),
                  onclick: () => openSession(false),
                },
                {
                  label: m.localSession(),
                  onclick: () => openSession(true),
                },
              ],
            }
          : { onclick: () => openSession(!canCreateSession) }),
      });
    if (canEdit)
      actions.push({
        icon: Save,
        label: m.save(),
        disabled: saveDisabled,
        onclick: save,
      });
    appHeader.setActions(actions);
    appHeader.setMenuActions(
      !creating && existingLoaded
        ? {
            onCopyToLibrary: () => (copyOpen = true),
            onDownload: () => void handleDownloadSetlist(),
          }
        : undefined,
    );
  });

  $effect(() => {
    const currentLibrary = library;
    const currentRoutePath = routePath;
    const routeKey = routeKeyFor(currentLibrary, currentRoutePath);
    if (routeKey === preserveRouteKey) {
      preserveRouteKey = "";
      loadGeneration += 1;
      return;
    }
    resetForRoute();
    untrack(() => void load(currentLibrary, currentRoutePath));
  });

  onDestroy(() => {
    appHeader.setTitle(undefined);
    appHeader.setActions();
    appHeader.setMenuActions();
  });
</script>

<svelte:head>
  <title>{setlist.title} · {m.appName()}</title>
</svelte:head>

<div class="flex min-h-full flex-col gap-3 px-3 py-3 md:gap-4 md:px-4 md:py-4">
  <CopyToLibraryDrawer
    open={copyOpen}
    sourceLibrary={library}
    sourcePath={path}
    isSetlist={true}
    onClose={() => (copyOpen = false)}
    onCopied={(target) => {
      message = m.copiedToLibrary({ library: target });
    }}
  />
  {#if creating && canEdit}
    <label class="grid gap-1">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.path()}
      </span>
      <input
        value={path}
        placeholder={m.setlistPath()}
        aria-label={m.path()}
        disabled={saving || loading}
        oninput={(event) => changeSetlistPath(event.currentTarget.value)}
        class="min-h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm shadow-sm focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
      />
    </label>
  {/if}
  {#if !creating && canEdit}
    <div class="flex justify-end">
      <DeleteFileMenu
        {library}
        {path}
        {baseCommit}
        kind="setlist"
        onMessage={(value) => (message = value)}
      />
    </div>
  {/if}
  {#if hasUnresolvedLocalLinks}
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
  <div class="relative min-w-0">
    <StatusOverlay loading={loading && !parseError && !pathError && !message} />
    {#if parseError || pathError || message}
      <div
        class="pointer-events-auto absolute right-2 top-2 z-20 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 shadow-sm dark:border-red-900 dark:bg-red-950 dark:text-red-200"
      >
        <p class="min-w-0 flex-1" role="alert">
          {parseError || pathError || message}
        </p>
        {#if message === m.conflict()}
          <IconButton
            icon={RefreshCw}
            label={m.reloadConflict()}
            onclick={reload}
          />
        {/if}
        {#if message === m.setlistLoadFailed()}
          <Button variant="secondary" icon={RefreshCw} onclick={retryLoad}>
            {m.retry()}
          </Button>
        {/if}
      </div>
    {/if}
    <section
      class="min-w-0 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:p-4"
    >
      {#if setlistRows.length}
        <div class="grid gap-2">
          {#each setlistRows as row (row.entry.id)}
            {#if canEdit}
              <div
                class="grid gap-1"
                data-setlist-row
                data-comment-empty={!row.entry.comment}
              >
                <article
                  class="grid min-w-0 gap-1 rounded-lg border border-neutral-200 bg-white px-2 py-1 dark:border-neutral-800 dark:bg-neutral-900"
                  data-setlist-entry
                >
                  <div class="flex min-w-0 items-center gap-2">
                    <div class="min-w-0 flex-1">
                      {#if row.songPath}
                        <a
                          class="block truncate text-sm font-semibold hover:text-brand-800 dark:hover:text-brand-200"
                          href={resolve("/lib/[library]/song/[...path]", {
                            library,
                            path: row.songPath,
                          })}
                        >
                          {row.entry.title ??
                            row.song?.title ??
                            row.entry.extends}
                        </a>
                      {:else}
                        <span class="block truncate text-sm font-semibold">
                          {row.entry.title ?? row.entry.extends}
                        </span>
                      {/if}
                      {#if row.song?.artist}
                        <span
                          class="block truncate text-[11px] text-neutral-500 dark:text-neutral-400"
                        >
                          {row.song.artist}
                        </span>
                      {/if}
                    </div>
                    <IconButton
                      icon={MessageSquare}
                      label={`${m.comment()} ${row.entry.title ?? row.song?.title ?? ""}`}
                      pressed={openCommentEntry === row.entry.id ||
                        Boolean(row.entry.comment)}
                      onclick={() => toggleComment(row.entry.id)}
                    />
                    <IconButton
                      icon={Trash2}
                      label={m.remove()}
                      onclick={() => remove(row.entry.id)}
                    />
                  </div>
                  <div class="flex min-w-0 items-center gap-1">
                    <IconButton
                      icon={ArrowUp}
                      label={m.moveUp()}
                      disabled={row.index === 0}
                      onclick={() => move(row.entry.id, row.index - 1)}
                    />
                    <IconButton
                      icon={ArrowDown}
                      label={m.moveDown()}
                      disabled={row.index === setlist.entries.length - 1}
                      onclick={() => move(row.entry.id, row.index + 1)}
                    />
                    <label class="relative h-10 w-14 shrink-0">
                      <span
                        class="pointer-events-none absolute left-1 top-0.5 text-[8px] leading-3 text-neutral-500"
                      >
                        {m.key()}
                      </span>
                      <input
                        aria-label={`${m.key()} ${row.entry.title ?? row.song?.title ?? ""}`}
                        value={row.entry.key ?? row.song?.key ?? ""}
                        onchange={(event) =>
                          update(
                            row.entry.id,
                            "key",
                            event.currentTarget.value,
                          )}
                        class="h-10 w-14 rounded-md border border-neutral-200 bg-white px-1 pt-2 text-center text-xs dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                      />
                    </label>
                    <label class="relative h-10 w-14 shrink-0">
                      <span
                        class="pointer-events-none absolute left-1 top-0.5 text-[8px] leading-3 text-neutral-500"
                      >
                        {m.capo()}
                      </span>
                      <input
                        type="number"
                        min="-11"
                        max="11"
                        step="1"
                        aria-label={`${m.capo()} ${row.entry.title ?? row.song?.title ?? ""}`}
                        value={row.entry.capo ?? ""}
                        onchange={(event) =>
                          update(
                            row.entry.id,
                            "capo",
                            event.currentTarget.value,
                          )}
                        class="h-10 w-14 rounded-md border border-neutral-200 bg-white px-1 pt-2 text-center text-xs dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                      />
                    </label>
                  </div>
                </article>
                {#if row.entry.comment || openCommentEntry === row.entry.id}
                  <label class="grid gap-1 px-1">
                    <span class="sr-only">
                      {m.comment()}
                      {row.entry.title ?? row.song?.title ?? ""}
                    </span>
                    <input
                      aria-label={`${m.comment()} ${row.entry.title ?? row.song?.title ?? ""}`}
                      placeholder={m.comment()}
                      value={row.entry.comment ?? ""}
                      onchange={(event) =>
                        update(
                          row.entry.id,
                          "comment",
                          event.currentTarget.value,
                        )}
                      class="min-h-10 min-w-0 rounded-md border border-neutral-200 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </label>
                {/if}
              </div>
            {:else}
              <article
                class="grid min-w-0 gap-2 rounded-lg border border-neutral-100 p-2 dark:border-neutral-800 sm:p-3"
              >
                <div class="min-w-0">
                  {#if row.songPath}
                    <a
                      class="break-words text-sm font-semibold hover:text-brand-800 dark:hover:text-brand-200"
                      href={resolve("/lib/[library]/song/[...path]", {
                        library,
                        path: row.songPath,
                      })}
                    >
                      {row.entry.title ?? row.song?.title ?? row.entry.extends}
                    </a>
                  {:else}
                    <span class="break-words text-sm font-semibold">
                      {row.entry.title ?? row.entry.extends}
                    </span>
                  {/if}
                  {#if row.song?.artist}
                    <p
                      class="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400"
                    >
                      {row.song.artist}
                    </p>
                  {/if}
                </div>
                <div
                  class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400"
                >
                  {#if row.entry.key ?? row.song?.key}
                    <span>
                      {labelValue(
                        m.key(),
                        row.entry.key ?? row.song?.key ?? "",
                      )}
                    </span>
                  {/if}
                  {#if row.entry.capo !== undefined}
                    <span>{m.capo()} {row.entry.capo}</span>
                  {/if}
                  {#if row.entry.comment}<span class="break-words">
                      {row.entry.comment}
                    </span>{/if}
                </div>
              </article>
            {/if}
          {/each}
        </div>
      {:else}
        <p class="text-sm text-neutral-500 dark:text-neutral-400">
          {m.emptySetlist()}
        </p>
      {/if}
    </section>
  </div>

  {#if canEdit}
    <section
      class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900 md:grid-cols-[minmax(0,1fr)_auto] md:items-end md:p-4"
    >
      <SongPicker
        songs={songPickerOptions}
        bind:value={selectedSong}
        label={m.chooseSong()}
        placeholder={m.searchPlaceholder()}
      />
      <Button
        variant="primary"
        icon={Plus}
        disabled={!selectedSong}
        onclick={addSelectedSong}
      >
        {m.addSong()}
      </Button>
    </section>
  {/if}
</div>
