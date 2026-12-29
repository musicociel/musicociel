<script lang="ts">
  import { songFormat, type SongFormat } from "../../../core/index.js";
  import {
    copyFileToLibrary,
    extractDeepReferencedPaths,
    listWritableLibraries,
    readLibraryFileBytes,
    type WritableLibraryTarget,
  } from "../library-transfer.js";
  import * as m from "../paraglide/messages.js";
  import { convertedPath, convertSong } from "../song-convert.js";
  import Button from "@musicociel/ui/Button.svelte";
  import ConversionWarnings from "./ConversionWarnings.svelte";
  import Drawer from "@musicociel/ui/Drawer.svelte";
  import SongFormatSelect from "./SongFormatSelect.svelte";

  interface Props {
    open: boolean;
    sourceLibrary: string;
    sourcePath: string;
    isSetlist?: boolean;
    onClose: () => void;
    onCopied?: (targetLibrary: string, targetPath: string) => void;
  }

  let {
    open,
    sourceLibrary,
    sourcePath,
    isSetlist = false,
    onClose,
    onCopied,
  }: Props = $props();

  const isMusicociel = $derived(
    isSetlist || /\.musicociel$/iu.test(sourcePath),
  );
  let targets = $state<WritableLibraryTarget[]>([]);
  let targetLibrary = $state("");
  let targetPath = $state("");
  let overwrite = $state(false);
  let includeReferences = $state(true);
  let referenceCount = $state(0);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let text = $state("");
  let original = $state<SongFormat>();
  let format = $state<SongFormat>("chordpro");

  const conversion = $derived.by(() => {
    if (!original || format === original) return undefined;
    try {
      return convertSong(text, format);
    } catch {
      return null;
    }
  });

  function chooseFormat(value: SongFormat) {
    format = value;
    targetPath =
      value === original ? sourcePath : convertedPath(sourcePath, value);
  }

  async function initDialog() {
    loading = true;
    error = "";
    overwrite = false;
    includeReferences = true;
    referenceCount = 0;
    targetPath = sourcePath;
    original = undefined;
    text = "";
    try {
      const list = await listWritableLibraries({
        browserLibraryLabel: m.localLibraryName(),
      });
      targets = list;
      const preferred =
        list.find((item) => item.id !== sourceLibrary) ?? list[0];
      targetLibrary = preferred?.id ?? "";
      if (isMusicociel) {
        try {
          const bytes = await readLibraryFileBytes(sourceLibrary, sourcePath);
          const text = new TextDecoder().decode(bytes);
          referenceCount = (
            await extractDeepReferencedPaths(
              sourceLibrary,
              sourcePath,
              text,
              async (lib, file) =>
                new TextDecoder().decode(await readLibraryFileBytes(lib, file)),
            )
          ).length;
        } catch {
          referenceCount = 0;
        }
      } else {
        try {
          const bytes = await readLibraryFileBytes(sourceLibrary, sourcePath);
          text = new TextDecoder().decode(bytes);
          original = songFormat(sourcePath, text);
          if (original) format = original;
        } catch {
          original = undefined;
        }
      }
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (open) void initDialog();
  });

  async function submit(event: Event) {
    event.preventDefault();
    if (busy || !targetLibrary || !targetPath.trim() || conversion === null)
      return;
    busy = true;
    error = "";
    try {
      const result = await copyFileToLibrary({
        sourceLibrary,
        sourcePath,
        targetLibrary,
        targetPath: targetPath.trim(),
        overwrite,
        includeReferences: isMusicociel && includeReferences,
        ...(conversion
          ? { content: new TextEncoder().encode(conversion.content) }
          : {}),
      });
      if (result.status === "exists") {
        error = m.fileAlreadyExists();
        return;
      }
      if (result.status === "forbidden") {
        error = m.forbidden();
        return;
      }
      if (result.status !== "copied") {
        error = m.saveError();
        return;
      }
      const chosen =
        targets.find((item) => item.id === targetLibrary)?.label ??
        targetLibrary;
      onCopied?.(chosen, targetPath.trim());
      onClose();
    } catch {
      error = m.saveError();
    } finally {
      busy = false;
    }
  }
</script>

<Drawer closeLabel={m.close()} {open} title={m.copyToLibrary()} {onClose}>
  {#if loading}
    <p class="text-sm text-neutral-500">{m.loading()}</p>
  {:else if targets.length === 0}
    <p class="text-sm text-neutral-600 dark:text-neutral-300">
      {m.noWritableLibraries()}
    </p>
  {:else}
    <form class="grid gap-4" onsubmit={(event) => void submit(event)}>
      <label class="grid gap-1 text-sm">
        <span class="font-medium">{m.targetLibrary()}</span>
        <select
          bind:value={targetLibrary}
          aria-label={m.targetLibrary()}
          class="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        >
          {#each targets as target (target.id)}
            <option value={target.id}>{target.label}</option>
          {/each}
        </select>
      </label>

      <label class="grid gap-1 text-sm">
        <span class="font-medium">{m.path()}</span>
        <input
          bind:value={targetPath}
          aria-label={m.path()}
          required
          class="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
      </label>

      {#if original}
        <SongFormatSelect value={format} onChange={chooseFormat} />
        <ConversionWarnings warnings={conversion?.warnings ?? []} />
        {#if conversion === null}
          <p role="alert" class="text-sm text-red-700 dark:text-red-300">
            {m.conversionFailed()}
          </p>
        {/if}
      {/if}

      {#if isMusicociel && referenceCount > 0}
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={includeReferences} />
          <span>{m.alsoCopyReferencedFiles({ count: referenceCount })}</span>
        </label>
      {/if}

      <label class="flex items-center gap-2 text-sm">
        <input type="checkbox" bind:checked={overwrite} />
        <span>{m.overwriteExisting()}</span>
      </label>

      {#if error}
        <p role="alert" class="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      {/if}

      <div class="flex justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onclick={onClose}
        >
          {m.cancel()}
        </Button>
        <Button
          type="submit"
          disabled={busy || !targetPath.trim() || conversion === null}
        >
          {m.copy()}
        </Button>
      </div>
    </form>
  {/if}
</Drawer>
