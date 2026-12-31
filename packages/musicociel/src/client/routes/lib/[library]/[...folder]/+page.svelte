<script lang="ts">
  import {
    Download,
    File,
    FilePlus,
    Folder,
    FolderPlus,
    ListMusic,
    ListPlus,
    MoreVertical,
    Music,
    Pencil,
    SlidersHorizontal,
    Trash2,
    Upload,
  } from "@lucide/svelte";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { getContext, onMount } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { isIgnoredFileName } from "@musicociel/repository";
  import {
    hasLibraryRight,
    libraryFileUrl,
    loadApiConfig,
    loadLibraries,
  } from "#lib/api";
  import { APP_HEADER_CONTEXT, type AppHeaderContext } from "#lib/app-header";
  import { confirmAction } from "#lib/confirm.svelte";
  import { connectivityState } from "#lib/connectivity.svelte";
  import { formatSongKey } from "#lib/chord-style";
  import {
    globalSearchIndex,
    refreshGlobalSearchIndex,
  } from "#lib/global-search-index.svelte";
  import SongFeatureIcons from "#lib/SongFeatureIcons.svelte";
  import {
    createLibraryFolder,
    deleteLibraryEntry,
    fileKind,
    fileName,
    folderFromParam,
    folderListing,
    isValidEntryName,
    joinPath,
    listLibraryPaths,
    renameLibraryEntry,
    writeLibraryFiles,
    type LibraryFilesUploadProgress,
  } from "#lib/library-files";
  import { downloadLibraryFile } from "#lib/library-transfer";
  import DownloadDialog from "#lib/ui/DownloadDialog.svelte";
  import { isLocalLibraryId, localRepositories } from "#lib/local-repositories";
  import * as m from "#lib/paraglide/messages.js";
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import Menu from "@musicociel/ui/Menu.svelte";
  import {
    menuDangerItemClass,
    menuItemClass,
  } from "@musicociel/ui/menu-classes.js";
  import Modal from "@musicociel/ui/Modal.svelte";
  import LinkButton from "@musicociel/ui/LinkButton.svelte";
  import {
    libraryFolderHref,
    librarySetlistHref,
    librarySongHref,
  } from "../../../library-routes.js";

  type Entry = { name: string; path: string; folder: boolean };

  const library = $derived(page.params.library ?? "");
  const folder = $derived(folderFromParam(page.params.folder ?? ""));
  const local = $derived(isLocalLibraryId(library));
  const header = getContext<AppHeaderContext>(APP_HEADER_CONTEXT);

  let paths = $state.raw<string[]>([]);
  let libraryName = $state("");
  let loading = $state(true);
  let missing = $state(false);
  let needsPermission = $state(false);
  let writable = $state(false);
  let busy = $state(false);
  let uploadProgress = $state<LibraryFilesUploadProgress>();
  let error = $state("");
  let notice = $state("");
  let dropTarget = $state<string>();
  let naming = $state<{ entry?: Entry; value: string; error: string }>();
  let fileInput = $state<HTMLInputElement>();

  const listing = $derived(folderListing(paths, folder));
  const icons = {
    song: Music,
    setlist: ListMusic,
    arrangement: SlidersHorizontal,
    other: File,
  };
  const indexedFilesByPath = $derived.by(() => {
    const map = new SvelteMap<
      string,
      (typeof globalSearchIndex.files)[number]
    >();
    for (const file of globalSearchIndex.files)
      if (file.library === library) map.set(file.path, file);
    return map;
  });
  const indexedSongsByPath = $derived.by(() => {
    const map = new SvelteMap<
      string,
      (typeof globalSearchIndex.allSongs)[number]
    >();
    for (const song of globalSearchIndex.allSongs)
      if (song.library === library) map.set(song.path, song);
    return map;
  });
  const indexedSetlistsByPath = $derived.by(() => {
    const map = new SvelteMap<
      string,
      (typeof globalSearchIndex.allSetlists)[number]
    >();
    for (const setlist of globalSearchIndex.allSetlists)
      if (setlist.library === library) map.set(setlist.path, setlist);
    return map;
  });
  const entries = $derived([
    ...listing.folders.map((item) => ({
      ...item,
      folder: true,
      href: folderHref(item.path),
      Icon: Folder,
      kind: undefined,
      indexed: undefined,
      song: undefined,
      setlist: undefined,
    })),
    ...listing.files.map((item) => {
      const indexed = indexedFilesByPath.get(item.path);
      const kind = indexed?.kind ?? fileKind(item.path);
      return {
        ...item,
        folder: false,
        href: fileHref(item.path),
        Icon: icons[kind],
        kind,
        indexed,
        song: indexedSongsByPath.get(item.path),
        setlist: indexedSetlistsByPath.get(item.path),
      };
    }),
  ]);
  const crumbs = $derived(
    folder
      .split("/")
      .filter(Boolean)
      .map((name, index, parts) => ({
        name,
        path: parts.slice(0, index + 1).join("/"),
      })),
  );
  const canWrite = $derived(
    writable && (local || connectivityState.server !== "offline"),
  );

  $effect(() => {
    header?.setTitle(libraryName || library);
    return () => header?.setTitle();
  });

  $effect(() => {
    void load(library);
  });

  function folderHref(path: string): string {
    return libraryFolderHref(library, path);
  }

  function fileHref(path: string): string | undefined {
    const indexed = indexedFilesByPath.get(path);
    const kind = indexed?.kind ?? fileKind(path);
    if (kind === "other") return undefined;
    if (kind === "arrangement")
      return indexed?.songPath
        ? resolve("/lib/[library]/daw/[...path]", {
            library,
            path: indexed.songPath,
          })
        : undefined;
    return kind === "setlist"
      ? librarySetlistHref(library, path)
      : librarySongHref(library, path);
  }

  function usefulSongTitle(path: string, title: string): string {
    const stem = fileName(path)
      .replace(/\.[^.]+$/, "")
      .trim()
      .toLowerCase();
    return title.trim().toLowerCase() === stem ? "" : title;
  }

  function newFileHref(kind: "song" | "setlist"): string {
    const href =
      kind === "song"
        ? resolve("/lib/[library]/edit/[...path]", { library, path: "" })
        : resolve("/lib/[library]/setlist/[...path]", {
            library,
            path: "",
          });
    return `${href}#${new URLSearchParams({ folder })}`;
  }

  async function load(id: string) {
    loading = true;
    missing = false;
    needsPermission = false;
    error = "";
    notice = "";
    paths = [];
    writable = false;
    libraryName = "";
    try {
      if (isLocalLibraryId(id)) {
        await localRepositories.init();
        const descriptor = localRepositories
          .listDescriptors({
            browserLibraries: true,
            localFiles: true,
            browserLibraryLabel: m.localLibraryName(),
            openedFilesLabel: m.openedFilesLibraryName(),
          })
          .find((item) => item.id === id);
        if (id !== library) return;
        if (!descriptor) {
          missing = true;
          return;
        }
        libraryName = descriptor.name;
        if (descriptor.permissionNeeded) {
          needsPermission = true;
          return;
        }
        writable = descriptor.canEdit && descriptor.kind !== "local-files";
      } else {
        const [config, libraryResult] = await Promise.all([
          loadApiConfig().catch(() => undefined),
          loadLibraries().catch(() => ({
            libraries: [],
            reachable: false,
          })),
        ]);
        if (id !== library) return;
        libraryName =
          libraryResult.libraries.find((item) => item.id === id)?.name ?? id;
        writable = Boolean(
          config?.superuser ||
          hasLibraryRight(config?.roles.libraries, id, "editor"),
        );
      }
      const listed = await listLibraryPaths(id);
      if (id === library) paths = listed;
    } catch (cause) {
      console.error(`Could not list library "${id}"`, cause);
      if (id === library) missing = true;
    } finally {
      if (id === library) loading = false;
    }
  }

  async function reload() {
    const id = library;
    const listed = await listLibraryPaths(id);
    if (id === library) paths = listed;
    void refreshGlobalSearchIndex();
  }

  async function run(name: string, action: () => Promise<void>) {
    busy = true;
    error = "";
    notice = "";
    try {
      await action();
    } catch (cause) {
      console.error(`Could not complete the action on "${name}"`, cause);
      error = m.fileActionFailed({ name });
    } finally {
      await reload().catch((cause: unknown) => console.error(cause));
      busy = false;
    }
  }

  async function reconnect() {
    if (await localRepositories.requestFolderPermission(library))
      await load(library);
  }

  async function upload(
    files: Array<{ path: string; file: globalThis.File }>,
    into: string,
  ) {
    if (!canWrite || busy || !files.length) return;
    const hidden = files.filter(({ path }) =>
      path.split("/").some(isIgnoredFileName),
    );
    const accepted = files
      .filter((item) => !hidden.includes(item))
      .map(({ path, file }) => ({ path: joinPath(into, path), file }));
    const existing = new Set(paths);
    const replaced = accepted.filter(({ path }) => existing.has(path));
    if (
      replaced.length &&
      !(await confirmAction({
        title: m.overwriteFilesTitle(),
        message: m.overwriteFilesConfirm({
          names: replaced.map(({ path }) => fileName(path)).join(", "),
        }),
        confirmLabel: m.replace(),
      }))
    )
      return;
    let current = "";
    busy = true;
    error = "";
    notice = "";
    try {
      await writeLibraryFiles(library, accepted, (progress) => {
        uploadProgress = progress;
        current = progress.current;
      });
      if (hidden.length)
        notice = m.uploadSkipped({
          names: hidden.map(({ path }) => path).join(", "),
        });
    } catch (cause) {
      console.error(`Could not upload "${current}"`, cause);
      error = m.fileActionFailed({ name: current });
    } finally {
      uploadProgress = undefined;
      await reload().catch((cause: unknown) => console.error(cause));
      busy = false;
    }
  }

  function pickedFiles() {
    const files = [...(fileInput?.files ?? [])];
    if (fileInput) fileInput.value = "";
    void upload(
      files.map((file) => ({ path: file.name, file })),
      folder,
    );
  }

  async function readEntry(
    entry: globalThis.FileSystemEntry,
    prefix: string,
  ): Promise<Array<{ path: string; file: globalThis.File }>> {
    const path = prefix + entry.name;
    if (entry.isFile) {
      const file = await new Promise<globalThis.File>((done, fail) =>
        (entry as globalThis.FileSystemFileEntry).file(done, fail),
      );
      return [{ path, file }];
    }
    const reader = (
      entry as globalThis.FileSystemDirectoryEntry
    ).createReader();
    const found: Array<{ path: string; file: globalThis.File }> = [];
    for (;;) {
      const batch = await new Promise<globalThis.FileSystemEntry[]>(
        (done, fail) => reader.readEntries(done, fail),
      );
      if (!batch.length) return found;
      for (const child of batch)
        found.push(...(await readEntry(child, `${path}/`)));
    }
  }

  function carriesFiles(event: globalThis.DragEvent): boolean {
    const types = event.dataTransfer?.types;
    // Dragging a row out of this page also advertises files.
    return Boolean(types?.includes("Files") && !dragging);
  }

  let dragging = false;

  function dragOver(event: globalThis.DragEvent) {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    const over = (event.target as Element).closest?.("[data-drop-folder]");
    dropTarget = over?.getAttribute("data-drop-folder") ?? folder;
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = canWrite ? "copy" : "none";
  }

  async function drop(event: globalThis.DragEvent) {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    const into = dropTarget ?? folder;
    dropTarget = undefined;
    if (!canWrite) return;
    const transfer = event.dataTransfer!;
    // Entries must be taken before the first await.
    const found = [...transfer.items]
      .map((item) => item.webkitGetAsEntry?.())
      .filter((entry): entry is globalThis.FileSystemEntry => Boolean(entry));
    const plain = [...transfer.files].map((file) => ({
      path: file.name,
      file,
    }));
    const files = found.length
      ? (await Promise.all(found.map((entry) => readEntry(entry, "")))).flat()
      : plain;
    await upload(files, into);
  }

  function dragOut(event: globalThis.DragEvent, entry: Entry) {
    dragging = true;
    if (local || entry.folder) return;
    const url = new URL(libraryFileUrl(library, entry.path), location.href);
    // Chromium saves the file when it is dropped outside the browser.
    event.dataTransfer?.setData(
      "DownloadURL",
      `application/octet-stream:${entry.name}:${url.href}`,
    );
  }

  let downloadPath = $state("");

  function download(path: string) {
    error = "";
    if ((indexedFilesByPath.get(path)?.kind ?? fileKind(path)) !== "other") {
      downloadPath = path;
      return;
    }
    void downloadLibraryFile(library, path).catch((cause: unknown) => {
      console.error(`Could not download "${path}"`, cause);
      error = m.fileActionFailed({ name: fileName(path) });
    });
  }

  async function remove(entry: Entry) {
    const confirmed = await confirmAction({
      title: m.delete(),
      message: entry.folder
        ? m.deleteFolderConfirm({ name: entry.name })
        : m.deleteFileConfirm({ name: entry.name }),
      confirmLabel: m.delete(),
    });
    if (!confirmed) return;
    await run(entry.name, () => deleteLibraryEntry(library, entry.path));
  }

  async function submitName(event: Event) {
    event.preventDefault();
    if (!naming) return;
    const { entry } = naming;
    const name = naming.value.trim();
    if (!isValidEntryName(name)) {
      naming.error = m.invalidName();
      return;
    }
    const taken = [...listing.folders, ...listing.files].some(
      (item) => item.name === name && item.path !== entry?.path,
    );
    if (taken) {
      naming.error = m.nameTaken();
      return;
    }
    naming = undefined;
    await run(name, async () => {
      if (!entry) {
        await createLibraryFolder(library, joinPath(folder, name));
        return;
      }
      if (!(await renameLibraryEntry(library, entry.path, name)))
        throw new Error(m.nameTaken());
    });
  }

  onMount(() => {
    const leave = (event: globalThis.DragEvent) => {
      if (!event.relatedTarget) dropTarget = undefined;
    };
    window.addEventListener("dragleave", leave);
    return () => window.removeEventListener("dragleave", leave);
  });
</script>

<svelte:head>
  <title>{libraryName || library} · {m.appName()}</title>
</svelte:head>

<svelte:window
  ondragover={dragOver}
  ondrop={(event) => void drop(event)}
  ondragend={() => (dragging = false)}
/>

<!-- eslint-disable svelte/no-navigation-without-resolve -- hrefs come from resolve() -->
<div class="mx-auto grid w-full max-w-3xl gap-3 p-3 pb-10">
  <nav aria-label={m.filePath()} class="min-w-0">
    <ol class="flex flex-wrap items-center gap-1 text-sm">
      <li>
        <a
          class="rounded px-1 py-1 font-semibold hover:underline"
          href={folderHref("")}
          data-drop-folder=""
          aria-current={folder ? undefined : "page"}
        >
          {libraryName || library}
        </a>
      </li>
      {#each crumbs as crumb (crumb.path)}
        <li class="flex min-w-0 items-center gap-1">
          <span aria-hidden="true">/</span>
          <a
            class="truncate rounded px-1 py-1 hover:underline"
            href={folderHref(crumb.path)}
            data-drop-folder={crumb.path}
            aria-current={crumb.path === folder ? "page" : undefined}
          >
            {crumb.name}
          </a>
        </li>
      {/each}
    </ol>
  </nav>

  {#if canWrite}
    <div class="flex flex-wrap gap-2">
      <LinkButton size="sm" icon={FilePlus} href={newFileHref("song")}>
        {m.newSong()}
      </LinkButton>
      <LinkButton
        size="sm"
        variant="secondary"
        icon={ListPlus}
        href={newFileHref("setlist")}
      >
        {m.newSetlist()}
      </LinkButton>
      <Button
        size="sm"
        variant="secondary"
        icon={FolderPlus}
        disabled={busy}
        onclick={() => (naming = { value: "", error: "" })}
      >
        {m.newFolder()}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        icon={Upload}
        disabled={busy}
        onclick={() => fileInput?.click()}
      >
        {m.upload()}
      </Button>
      <input
        bind:this={fileInput}
        type="file"
        multiple
        class="hidden"
        data-testid="library-upload"
        onchange={pickedFiles}
      />
    </div>
  {/if}

  {#if uploadProgress}
    <div class="grid gap-1" role="status" aria-live="polite">
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {m.uploadingFiles({
          done: uploadProgress.done,
          total: uploadProgress.total,
          name: uploadProgress.current,
        })}
      </p>
      <progress
        class="h-2 w-full accent-brand-700"
        value={uploadProgress.done}
        max={uploadProgress.total}
      ></progress>
    </div>
  {/if}
  {#if error}<Alert>{error}</Alert>{/if}
  {#if notice}<p class="text-sm" role="status">{notice}</p>{/if}

  <Card class={dropTarget === folder ? "ring-2 ring-brand-500" : ""}>
    {#if needsPermission}
      <Button onclick={() => void reconnect()}>{m.reconnectFolder()}</Button>
    {:else if missing}
      <p class="text-sm">{m.libraryNotFound()}</p>
    {:else if loading}
      <p class="text-sm text-neutral-500" role="status">{m.loading()}</p>
    {:else if !entries.length}
      <p class="text-sm text-neutral-500">{m.emptyFolder()}</p>
    {:else}
      <ul
        class="divide-y divide-neutral-200 dark:divide-neutral-800"
        aria-busy={busy}
      >
        {#each entries as entry (`${entry.folder}:${entry.path}`)}
          <li
            class={`flex min-w-0 items-center gap-2 ${dropTarget === entry.path ? "rounded ring-2 ring-brand-500" : ""}`}
            data-drop-folder={entry.folder ? entry.path : undefined}
          >
            {#snippet label()}
              <entry.Icon size={18} class="shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium">{entry.name}</span>
                {#if !entry.folder}
                  <span
                    class="flex h-4 min-w-0 items-center gap-1 text-[11px] leading-4 text-neutral-500 dark:text-neutral-400"
                  >
                    {#if entry.song}
                      {#if entry.song.key}
                        <span
                          class="shrink-0 rounded bg-brand-50 px-1 font-semibold text-brand-800 dark:bg-brand-950 dark:text-brand-200"
                        >
                          <span class="sr-only">{m.key()}</span>
                          {formatSongKey(entry.song.key)}
                        </span>
                      {/if}
                      <span class="min-w-0 truncate">
                        {#if usefulSongTitle(entry.path, entry.song.title)}
                          <span
                            class="font-medium text-neutral-600 dark:text-neutral-300"
                          >
                            {usefulSongTitle(entry.path, entry.song.title)}
                          </span>
                        {/if}
                        {#if entry.song.artist}
                          {#if usefulSongTitle(entry.path, entry.song.title)}
                            <span aria-hidden="true"> · </span>
                          {/if}
                          {entry.song.artist}
                        {/if}
                      </span>
                      <SongFeatureIcons
                        hasLyrics={entry.song.hasLyrics}
                        hasChords={entry.song.hasChords}
                        hasScore={entry.song.hasScore}
                        size={14}
                      />
                    {:else if entry.kind === "arrangement"}
                      <span class="shrink-0 font-medium">
                        {m.arrangement()}
                      </span>
                      {#if entry.indexed?.songPath}
                        <span class="min-w-0 flex-1 truncate">
                          {fileName(entry.indexed.songPath)}
                        </span>
                      {/if}
                    {:else if entry.setlist}
                      <span class="min-w-0 flex-1 truncate">
                        {entry.setlist.title}
                      </span>
                    {/if}
                  </span>
                {/if}
              </span>
            {/snippet}
            {#if entry.href}
              <a
                class="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-sm"
                href={entry.href}
                draggable="true"
                ondragstart={(event) => dragOut(event, entry)}
              >
                {@render label()}
              </a>
            {:else}
              <button
                type="button"
                class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm"
                draggable="true"
                ondragstart={(event) => dragOut(event, entry)}
                onclick={() => download(entry.path)}
              >
                {@render label()}
              </button>
            {/if}
            {#if !entry.folder || canWrite}
              <Menu
                label={m.libraryActions({ name: entry.name })}
                class="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                {#snippet trigger()}
                  <MoreVertical size={16} aria-hidden="true" />
                {/snippet}
                {#if !entry.folder}
                  <button
                    type="button"
                    class={menuItemClass}
                    onclick={() => download(entry.path)}
                  >
                    <Download size={16} aria-hidden="true" />
                    {m.download()}
                  </button>
                {/if}
                {#if canWrite}
                  <button
                    type="button"
                    class={menuItemClass}
                    disabled={busy}
                    onclick={() =>
                      (naming = { entry, value: entry.name, error: "" })}
                  >
                    <Pencil size={16} aria-hidden="true" />
                    {m.rename()}
                  </button>
                {/if}
                {#if canWrite}
                  <button
                    type="button"
                    class={menuDangerItemClass}
                    disabled={busy}
                    onclick={() => void remove(entry)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                    {m.delete()}
                  </button>
                {/if}
              </Menu>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </Card>
  {#if canWrite}
    <p class="hidden text-center text-xs text-neutral-500 sm:block">
      {m.dropToUpload()}
    </p>
  {/if}
</div>

{#if naming}
  <Modal
    title={naming.entry ? m.rename() : m.newFolder()}
    onClose={() => (naming = undefined)}
  >
    <form class="grid gap-4" onsubmit={(event) => void submitName(event)}>
      <Field label={naming.entry ? m.newName() : m.folderName()}>
        <input class={inputClass} type="text" bind:value={naming.value} />
      </Field>
      {#if naming.error}<Alert>{naming.error}</Alert>{/if}
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onclick={() => (naming = undefined)}>
          {m.cancel()}
        </Button>
        <Button type="submit" variant="primary">
          {naming.entry ? m.rename() : m.create()}
        </Button>
      </div>
    </form>
  </Modal>
{/if}

{#if downloadPath}
  <DownloadDialog
    {library}
    path={downloadPath}
    onClose={() => (downloadPath = "")}
  />
{/if}
