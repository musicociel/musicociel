<script lang="ts">
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import { RefreshCw } from "@lucide/svelte";
  import { metadata, parse as parseChordPro } from "@musicociel/chordpro";
  import type { ChordProSong } from "@musicociel/chordpro";
  import {
    parseSong,
    songFormat,
    type SongFormat,
  } from "../../../../../../core/index.js";
  import {
    authHeaders,
    commitFromWriteResponse,
    hasLibraryRight,
    libraryFileUrl,
    loadApiConfig,
    putNewLibraryFile,
    readLibraryFileAtHead,
    type LibraryHead,
    appLinkParams,
  } from "#lib/api";
  import { isLocalLibraryId, localRepositories } from "#lib/local-repositories";
  import { repositories } from "#lib/repositories";
  import * as m from "#lib/paraglide/messages.js";
  import { ensureChordProExtension, isEditorSaveReady } from "#lib/song-editor";
  import IconButton from "#lib/ui/IconButton.svelte";
  import SongSourceEditor from "../../../../SongSourceEditor.svelte";

  const library = $derived(page.params.library ?? "");
  const routePath = $derived(page.params.path ?? "new");
  const creating = $derived(routePath === "new");
  const startFolder = appLinkParams(page.url.hash).get("folder");
  let path = $state(startFolder ? `${startFolder}/` : "");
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
  let song = $state<ChordProSong>(parseChordPro(initialSource));
  let songTitle = $derived(metadata(song).title ?? path);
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
      await repositories.init();
      const backend = await repositories.get(library);
      if (!backend) throw new Error(m.error());
      if (backend.kind === "remote") {
        const reloaded = await readLibraryFileAtHead(library, path);
        source = reloaded.text;
        baseCommit = reloaded.commit;
      } else {
        source = await backend.readText(path);
      }
      sourceFormat = songFormat(path, source);
      baselineSource = source;
      baselinePath = path;
      song = parsePreview(path, source, sourceFormat);
      message = "";
    } catch {
      message = m.error();
    }
  }

  async function save() {
    if (!isEditorSaveReady(loading, loaded)) return;
    message = "";
    if (!path.trim() || path.endsWith("/")) {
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
    void load();
  });
</script>

<svelte:head>
  <title>{creating ? m.newSong() : songTitle} · {m.appName()}</title>
</svelte:head>

<SongSourceEditor
  {source}
  onSourceChange={updateSource}
  {song}
  previewTitle={metadata(song).title ?? path}
  {dirty}
  allowLeave={() => saveNavigation}
  {canEdit}
  {loading}
  error={message}
  saveDisabled={!isEditorSaveReady(loading, loaded) ||
    !canEdit ||
    (!isLocalLibraryId(library) && !baseCommit)}
  onSave={save}
  closeHref={creating
    ? resolve("/")
    : resolve("/lib/[library]/song/[...path]", { library, path })}
>
  {#snippet heading()}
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
  {/snippet}
  {#snippet actions()}
    {#if message === m.conflict()}
      <IconButton
        icon={RefreshCw}
        label={m.reloadConflict()}
        onclick={reload}
      />
    {/if}
  {/snippet}
</SongSourceEditor>
