<script lang="ts">
  import {
    copyFileToLibrary,
    extractSetlistReferencedPaths,
    listWritableLibraries,
    readLibraryFileBytes,
    type WritableLibraryTarget,
  } from "../library-transfer.js";
  import * as m from "../paraglide/messages.js";
  import Button from "./Button.svelte";
  import Drawer from "./Drawer.svelte";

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

  let targets = $state<WritableLibraryTarget[]>([]);
  let targetLibrary = $state("");
  let targetPath = $state("");
  let overwrite = $state(false);
  let includeReferences = $state(true);
  let referenceCount = $state(0);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");

  async function initDialog() {
    loading = true;
    error = "";
    overwrite = false;
    includeReferences = true;
    referenceCount = 0;
    targetPath = sourcePath;
    try {
      const list = await listWritableLibraries({
        browserLibraryLabel: m.localLibraryName(),
      });
      targets = list;
      const preferred =
        list.find((item) => item.id !== sourceLibrary) ?? list[0];
      targetLibrary = preferred?.id ?? "";
      if (isSetlist) {
        try {
          const bytes = await readLibraryFileBytes(sourceLibrary, sourcePath);
          const text = new TextDecoder().decode(bytes);
          referenceCount = extractSetlistReferencedPaths(
            sourcePath,
            text,
          ).length;
        } catch {
          referenceCount = 0;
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
    if (busy || !targetLibrary || !targetPath.trim()) return;
    busy = true;
    error = "";
    try {
      const result = await copyFileToLibrary({
        sourceLibrary,
        sourcePath,
        targetLibrary,
        targetPath: targetPath.trim(),
        overwrite,
        includeReferences: isSetlist && includeReferences,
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

<Drawer {open} title={m.copyToLibrary()} {onClose}>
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

      {#if isSetlist && referenceCount > 0}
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
        <Button type="submit" disabled={busy || !targetPath.trim()}>
          {m.copy()}
        </Button>
      </div>
    </form>
  {/if}
</Drawer>
