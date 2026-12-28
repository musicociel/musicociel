<script lang="ts">
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import { RefreshCw, Save, X } from "@lucide/svelte";
  import { metadata, parse as parseChordPro } from "@musicociel/chordpro";
  import type { ChordProSong } from "@musicociel/chordpro";
  import {
    parseSong,
    songFormat,
    type SongFormat,
  } from "../../../../../../core/index.js";
  import HeaderStart from "#lib/HeaderStart.svelte";
  import {
    authHeaders,
    commitFromWriteResponse,
    hasLibraryRight,
    libraryFileUrl,
    loadApiConfig,
    putNewLibraryFile,
    readLibraryFileAtHead,
    type LibraryHead,
  } from "#lib/api";
  import { isLocalLibraryId, localRepositories } from "#lib/local-repositories";
  import * as m from "#lib/paraglide/messages.js";
  import SongHeaderSubline from "#lib/SongHeaderSubline.svelte";
  import { ensureChordProExtension, isEditorSaveReady } from "#lib/song-editor";
  import { installUnsavedGuard } from "../../../../unsaved-guard.js";
  import {
    chordNameStyleFromStorage,
    notationForChordNameStyle,
    type ChordNameStyle,
  } from "#lib/song-layout";
  import SongText from "#lib/SongText.svelte";
  import Button from "#lib/ui/Button.svelte";
  import IconButton from "#lib/ui/IconButton.svelte";
  import StatusOverlay from "#lib/ui/StatusOverlay.svelte";
  import SegmentedControl from "#lib/ui/SegmentedControl.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";

  const library = $derived(page.params.library ?? "");
  const routePath = $derived(page.params.path ?? "new");
  const creating = $derived(routePath === "new");
  let path = $state("");
  const initialSource = `{title: ${m.newSong()}}\n\n`;
  let source = $state(initialSource);
  let baselineSource = $state(initialSource);
  let baselinePath = $state("");
  let sourceFormat = $state<SongFormat | undefined>();
  let baseCommit = $state("");
  let loading = $state(true);
  let loaded = $state(false);
  let canEdit = $state(false);
  let dirty = $derived(
    loaded && (source !== baselineSource || path !== baselinePath),
  );
  let saveNavigation = false;
  let message = $state("");
  let editorView = $state("source");
  let chordNames = $state<ChordNameStyle>("source");
  let song = $state<ChordProSong>(parseChordPro(initialSource));
  let songTitle = $derived(metadata(song).title ?? path);
  const editorViewOptions = [
    { value: "source", label: m.source() },
    { value: "preview", label: m.preview() },
  ];

  installUnsavedGuard(
    () => dirty,
    m.confirmLeaveEditor(),
    () => saveNavigation,
  );

  function parsePreview(
    path: string,
    text: string,
    format: SongFormat | undefined = sourceFormat,
  ): ChordProSong {
    try {
      const parsed = parseSong(path, text, format);
      if (message === m.error()) message = "";
      return parsed;
    } catch {
      message = m.error();
      return parseChordPro("");
    }
  }

  async function load() {
    loading = true;
    sourceFormat = creating ? "chordpro" : undefined;
    try {
      if (isLocalLibraryId(library)) {
        await localRepositories.init();
        const backend = localRepositories.get(library);
        canEdit = Boolean(
          backend &&
          (backend.access === "write" || backend.kind === "local-files"),
        );
        if (!backend || !canEdit) {
          message = m.forbidden();
          return;
        }
        if (!creating) {
          path = routePath;
          source = await backend.readText(routePath);
          sourceFormat = songFormat(path, source);
          baselineSource = source;
          baselinePath = path;
          song = parsePreview(path, source, sourceFormat);
        }
        loaded = true;
        return;
      }
      const config = await loadApiConfig();
      canEdit = Boolean(
        config.superuser ||
        config.rights.server.includes("edit") ||
        hasLibraryRight(config.rights.libraries, library, "edit"),
      );
      if (!canEdit) {
        message = m.forbidden();
        return;
      }
      const libraries = (await fetch("/api/libraries").then((response) =>
        response.json(),
      )) as LibraryHead[];
      baseCommit = libraries.find((item) => item.name === library)?.head ?? "";
      if (!baseCommit) throw new Error(m.error());
      if (!creating) {
        path = routePath;
        const response = await fetch(libraryFileUrl(library, routePath));
        if (!response.ok) throw new Error(m.error());
        source = await response.text();
        sourceFormat = songFormat(path, source);
        baselineSource = source;
        baselinePath = path;
        song = parsePreview(path, source, sourceFormat);
      }
      loaded = true;
    } catch {
      message = m.error();
    } finally {
      loading = false;
    }
  }

  function updateSource(value: string) {
    source = value;
    song = parsePreview(path, source);
  }

  async function reload() {
    try {
      if (isLocalLibraryId(library)) {
        await localRepositories.init();
        const backend = localRepositories.get(library);
        if (!backend) throw new Error(m.error());
        source = await backend.readText(path);
        sourceFormat = songFormat(path, source);
        baselineSource = source;
        baselinePath = path;
        song = parsePreview(path, source, sourceFormat);
        message = "";
        return;
      }
      const reloaded = await readLibraryFileAtHead(library, path);
      source = reloaded.text;
      sourceFormat = songFormat(path, source);
      baselineSource = source;
      baselinePath = path;
      song = parsePreview(path, source, sourceFormat);
      baseCommit = reloaded.commit;
      message = "";
    } catch {
      message = m.error();
    }
  }

  async function save() {
    if (!isEditorSaveReady(loading, loaded)) return;
    message = "";
    if (!path.trim()) {
      message = m.enterPath();
      return;
    }
    const savePath = creating ? ensureChordProExtension(path) : path;
    path = savePath;
    const sentSource = source;
    const sentPath = savePath;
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
        if (wasCreating) path = sentPath;
        baselineSource = sentSource;
        baselinePath = sentPath;
        if (
          backend.kind === "local-files" &&
          !localRepositories.getOpenedFilesRepository().hasFileHandle(sentPath)
        ) {
          message = m.savedAsDownload();
        }
        if (wasCreating && source !== sentSource) {
          saveNavigation = true;
          try {
            await goto(
              resolve("/lib/[library]/edit/[...path]", {
                library,
                path: sentPath,
              }),
              { replaceState: true },
            );
          } finally {
            saveNavigation = false;
          }
          return;
        }
        if (source !== sentSource || path !== sentPath) return;
        await goto(
          resolve("/lib/[library]/song/[...path]", { library, path: sentPath }),
        );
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
    try {
      baseCommit = await commitFromWriteResponse(response);
    } catch {
      message = m.saveError();
      return;
    }
    if (wasCreating) path = sentPath;
    baselineSource = sentSource;
    baselinePath = sentPath;
    if (wasCreating && source !== sentSource) {
      saveNavigation = true;
      try {
        await goto(
          resolve("/lib/[library]/edit/[...path]", {
            library,
            path: sentPath,
          }),
          { replaceState: true },
        );
      } finally {
        saveNavigation = false;
      }
      return;
    }
    if (source !== sentSource || path !== sentPath) {
      return;
    }
    await goto(
      resolve("/lib/[library]/song/[...path]", { library, path: sentPath }),
    );
  }

  onMount(() => {
    chordNames = chordNameStyleFromStorage(
      localStorage.getItem("musicociel.chordNames"),
    );
    void load();
  });
</script>

<svelte:head>
  <title>{creating ? m.newSong() : songTitle} · {m.appName()}</title>
</svelte:head>

<div class="flex h-full min-h-0 flex-col">
  <header
    class="z-10 flex h-11 shrink-0 items-center gap-1 border-b border-neutral-200 bg-white px-2 dark:border-neutral-800 dark:bg-neutral-900 md:h-12 md:gap-2 md:px-4"
  >
    <HeaderStart />
    {#if creating}
      <label class="min-w-0 flex-1">
        <span class="sr-only">{m.path()}</span>
        <input
          bind:value={path}
          placeholder={m.newSongPath()}
          aria-label={m.path()}
          class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-2 text-sm shadow-sm focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 sm:px-3"
        />
      </label>
    {:else}
      <h1 class="min-w-0 flex-1 truncate text-sm font-semibold md:text-base">
        {songTitle}
      </h1>
    {/if}
    {#if dirty}
      <span
        class="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-300"
        role="status"
        aria-label={m.unsavedChanges()}
        title={m.unsavedChanges()}
      >
        <span class="hidden sm:inline">{m.unsavedChanges()}</span>
        <span
          class="inline-block size-2 rounded-full bg-amber-500 sm:hidden"
          aria-hidden="true"
        ></span>
      </span>
    {/if}
    <div class="ml-auto flex shrink-0 items-center gap-0.5">
      {#if message === m.conflict()}
        <IconButton
          icon={RefreshCw}
          label={m.reloadConflict()}
          onclick={reload}
        />
      {/if}
      <a
        class="inline-flex h-8 min-h-8 w-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
        href={creating
          ? resolve("/")
          : resolve("/lib/[library]/song/[...path]", { library, path })}
        aria-label={m.closeEditor()}
        title={m.closeEditor()}
      >
        <X size={18} aria-hidden="true" />
      </a>
      <Button
        size="sm"
        icon={Save}
        disabled={!isEditorSaveReady(loading, loaded) ||
          !canEdit ||
          (!isLocalLibraryId(library) && !baseCommit)}
        onclick={save}
      >
        <span class="hidden sm:inline">{m.save()}</span>
        <span class="sr-only sm:hidden">{m.save()}</span>
      </Button>
      <MoreMenu />
    </div>
  </header>

  {#if canEdit}
    <div
      class="flex shrink-0 justify-center px-3 py-1 md:hidden"
      data-editor-tabs
    >
      <SegmentedControl
        ariaLabel={m.preview()}
        options={editorViewOptions}
        value={editorView}
        onChange={(value) => (editorView = value)}
      />
    </div>
  {/if}
  <div class="relative min-h-0 flex-1">
    <StatusOverlay {loading} error={message} />
    {#if canEdit}
      <div
        class="grid h-full min-h-0 gap-3 overflow-hidden p-3 md:grid-cols-2 md:p-4"
      >
        <section
          class={`min-h-0 flex-col ${
            editorView === "source" ? "flex" : "hidden"
          } md:flex`}
        >
          <label class="sr-only" for="chordpro-source">{m.source()}</label>
          <textarea
            id="chordpro-source"
            value={source}
            spellcheck="false"
            oninput={(event) => updateSource(event.currentTarget.value)}
            class="min-h-0 flex-1 resize-none rounded-lg border border-neutral-200 bg-white p-3 font-mono text-sm leading-6 text-neutral-900 shadow-sm focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
          ></textarea>
        </section>
        <section
          class={`min-h-0 flex-col ${
            editorView === "preview" ? "flex" : "hidden"
          } md:flex`}
        >
          <h2
            class="mb-2 shrink-0 text-xs font-semibold uppercase tracking-wide text-neutral-500"
          >
            {m.preview()}
          </h2>
          <div
            class="min-h-0 flex-1 overflow-auto rounded-lg border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div
              class="border-b border-neutral-100 px-3 py-2 dark:border-neutral-800"
              data-editor-preview-header
            >
              <h3 class="break-words text-sm font-semibold">
                {metadata(song).title ?? path}
              </h3>
              <SongHeaderSubline
                {song}
                artist={metadata(song).artist}
                class="text-xs text-neutral-500 dark:text-neutral-400"
              />
            </div>
            <SongText
              {song}
              displayNotation={notationForChordNameStyle(chordNames)}
            />
          </div>
        </section>
      </div>
    {/if}
  </div>
</div>
