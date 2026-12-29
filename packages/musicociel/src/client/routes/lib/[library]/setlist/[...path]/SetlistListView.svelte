<script lang="ts">
  import type { Snippet } from "svelte";
  import { FolderOpen } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import Button from "@musicociel/ui/Button.svelte";

  interface Props {
    isNew: boolean;
    pathInput: string;
    saving: boolean;
    onPathInput: (value: string) => void;
    showLinkedFilesBanner: boolean;
    onOpenFolder: () => void;
    linkFolderInput: HTMLInputElement | undefined;
    onLinkFolderInput: (event: Event) => void;
    parseError: string;
    message: string;
    children: Snippet;
  }

  let {
    isNew,
    pathInput,
    saving,
    onPathInput,
    showLinkedFilesBanner,
    onOpenFolder,
    linkFolderInput = $bindable(),
    onLinkFolderInput,
    parseError,
    message,
    children,
  }: Props = $props();
</script>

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
            onPathInput((event.currentTarget as HTMLInputElement).value)}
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
          onclick={onOpenFolder}
        >
          {m.openFolderForLinkedFiles()}
        </Button>
        <input
          bind:this={linkFolderInput}
          type="file"
          webkitdirectory
          class="hidden"
          onchange={onLinkFolderInput}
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

    {@render children()}
  </div>
</div>
