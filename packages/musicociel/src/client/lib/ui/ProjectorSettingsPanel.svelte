<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { getLibraries } from "#lib/api";
  import {
    deleteProjectorImage,
    getProjectorImage,
    BrowserPublicationStore,
    putProjectorImage,
  } from "#lib/storage";
  import {
    DEFAULT_PROJECTOR_SETTINGS,
    parseProjectorSettings,
    type ProjectorBackground,
    type ProjectorSettings,
  } from "#lib/projector-options";
  import { syncLibraryPublication } from "#lib/library";
  import { isLibraryEnabledLocally } from "#lib/library-availability";
  import * as m from "#lib/paraglide/messages.js";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";

  interface Props {
    open: boolean;
    onClose: () => void;
    onBackgroundChange: (url: string) => void;
    onSettingsChange: (settings: ProjectorSettings) => void;
  }

  interface BackgroundFile {
    library: string;
    label: string;
    path: string;
  }

  const LOCAL_IMAGE_SELECTION = "local";

  let { open, onClose, onBackgroundChange, onSettingsChange }: Props = $props();
  let settings = $state<ProjectorSettings>(DEFAULT_PROJECTOR_SETTINGS);
  let files = $state<BackgroundFile[]>([]);
  let selectedFile = $state("");
  let loading = $state(false);
  let error = $state("");
  let currentObjectUrl = "";

  function setBackgroundUrl(url: string) {
    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = url;
    onBackgroundChange(url);
  }

  function selectionForBackground(background: ProjectorBackground): string {
    if (background.kind === "local") return LOCAL_IMAGE_SELECTION;
    if (background.kind === "library")
      return `${background.library}\0${background.path}`;
    return "";
  }

  function saveSettings(next: ProjectorSettings) {
    settings = parseProjectorSettings(next);
    localStorage.setItem("musicociel.projector", JSON.stringify(settings));
    onSettingsChange(settings);
  }

  async function loadBackground(background: ProjectorBackground) {
    if (background.kind === "none") {
      setBackgroundUrl("");
      return;
    }
    if (background.kind === "local") {
      const blob = await getProjectorImage();
      setBackgroundUrl(blob ? URL.createObjectURL(blob) : "");
      return;
    }
    const store = new BrowserPublicationStore(background.library);
    try {
      const library = (await getLibraries()).find(
        (item) => item.id === background.library,
      );
      if (!library) {
        setBackgroundUrl("");
        return;
      }
      if (isLibraryEnabledLocally(library.id)) {
        await syncLibraryPublication(library, store, location.origin, fetch);
      }
      const file = await store.get(background.path);
      setBackgroundUrl(
        file
          ? URL.createObjectURL(
              new window.Blob([file.bytes], {
                type: imageMimeType(background.path),
              }),
            )
          : "",
      );
    } catch {
      setBackgroundUrl("");
    } finally {
      await store.close();
    }
  }

  function imageMimeType(path: string): string {
    const extension = path.split(".").at(-1)?.toLowerCase();
    return extension === "svg"
      ? "image/svg+xml"
      : extension === "gif"
        ? "image/gif"
        : extension === "webp"
          ? "image/webp"
          : extension === "png"
            ? "image/png"
            : "image/jpeg";
  }

  async function loadFiles() {
    loading = true;
    error = "";
    try {
      const libraries = await getLibraries();
      const found = await Promise.all(
        libraries.map(async (library) => {
          const store = new BrowserPublicationStore(library.id);
          try {
            if (isLibraryEnabledLocally(library.id)) {
              await syncLibraryPublication(
                library,
                store,
                location.origin,
                fetch,
              );
            }
            return (await store.list())
              .filter((path) => /\.(?:png|jpe?g|webp|gif|svg)$/iu.test(path))
              .map((path) => ({
                library: library.id,
                label: library.name,
                path,
              }));
          } finally {
            await store.close();
          }
        }),
      );
      files = found.flat();
      selectedFile = selectionForBackground(settings.background);
    } catch {
      error = m.projectorBackgroundLoadFailed();
    } finally {
      loading = false;
    }
  }

  async function chooseLibraryFile(value: string) {
    if (value === LOCAL_IMAGE_SELECTION) return;
    selectedFile = value;
    if (!value) {
      const background = { kind: "none" } as const;
      saveSettings({ ...settings, background });
      setBackgroundUrl("");
      await deleteProjectorImage();
      return;
    }
    const [library, ...pathParts] = value.split("\0");
    const path = pathParts.join("\0");
    if (!library || !path) return;
    const background = { kind: "library", library, path } as const;
    saveSettings({ ...settings, background });
    setBackgroundUrl("");
    await deleteProjectorImage();
    await loadBackground(background);
  }

  async function chooseLocalFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    await putProjectorImage(file);
    const background = { kind: "local" } as const;
    saveSettings({ ...settings, background });
    selectedFile = LOCAL_IMAGE_SELECTION;
    setBackgroundUrl(URL.createObjectURL(file));
  }

  function setTitle(show: boolean) {
    saveSettings({ ...settings, title: show ? "header" : "off" });
  }

  function setDim(value: string) {
    const dim = Number(value);
    if (Number.isFinite(dim) && dim >= 0 && dim <= 0.8)
      saveSettings({ ...settings, dim });
  }

  onMount(() => {
    settings = parseProjectorSettings(
      localStorage.getItem("musicociel.projector"),
    );
    onSettingsChange(settings);
    void loadBackground(settings.background);
    void loadFiles();
  });

  onDestroy(() => {
    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
  });
</script>

{#if open}
  <section
    class="fixed right-4 top-16 z-30 grid w-[min(22rem,calc(100vw-2rem))] gap-3 rounded-xl border border-neutral-700 bg-neutral-950/95 p-4 text-white shadow-xl backdrop-blur"
    aria-label={m.projectorSettings()}
  >
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-sm font-semibold">{m.projectorSettings()}</h2>
      <button
        type="button"
        class="rounded-md px-2 py-1 text-xs hover:bg-white/10"
        onclick={onClose}
      >
        {m.close()}
      </button>
    </div>
    <div class="relative grid gap-3 pt-5">
      <StatusOverlay loadingText={m.loading()} {loading} {error} />
      <label class="flex min-h-9 items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={settings.title === "header"}
          onchange={(event) => setTitle(event.currentTarget.checked)}
          class="size-4 accent-violet-500"
        />
        <span>{m.projectorShowTitle()}</span>
      </label>
      <label class="grid gap-1 text-xs">
        <span>{m.projectorBackground()}</span>
        <select
          value={selectedFile}
          disabled={loading}
          onchange={(event) =>
            void chooseLibraryFile(event.currentTarget.value)}
          class="min-h-9 min-w-0 rounded-md border border-white/20 bg-neutral-900 px-2"
        >
          <option value="">{m.noBackground()}</option>
          {#if settings.background.kind === "local"}
            <option value={LOCAL_IMAGE_SELECTION}>
              {m.projectorLocalImage()}
            </option>
          {/if}
          {#each files as file (`${file.library}\0${file.path}`)}
            <option value={`${file.library}\0${file.path}`}>
              {file.label} · {file.path}
            </option>
          {/each}
        </select>
      </label>
      <label class="grid gap-1 text-xs">
        <span>{m.projectorLocalImage()}</span>
        <input
          type="file"
          accept="image/*"
          onchange={(event) => void chooseLocalFile(event)}
          class="min-w-0 text-xs file:mr-2 file:rounded-md file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-white"
        />
      </label>
      <label class="grid gap-1 text-xs">
        <span>{m.projectorDim({ value: settings.dim.toFixed(2) })}</span>
        <input
          type="range"
          min="0"
          max="0.8"
          step="0.05"
          value={settings.dim}
          oninput={(event) => setDim(event.currentTarget.value)}
        />
      </label>
    </div>
  </section>
{/if}
