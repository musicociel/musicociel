<script lang="ts">
  import Drawer from "@musicociel/ui/Drawer.svelte";
  import type { SongFormat } from "../../core/index.js";
  import { extractSongMetadataFields, songFormat } from "../../core/index.js";
  import {
    libraryFileParentHref,
    libraryFolderHref,
    librarySongHref,
  } from "../routes/library-routes.js";
  import { globalSearchIndex } from "./global-search-index.svelte.js";
  import { parentFolder } from "./library-files.js";
  import * as m from "./paraglide/messages.js";

  interface Props {
    open: boolean;
    title: string;
    text?: string | undefined;
    path?: string | undefined;
    library?: string | undefined;
    format?: SongFormat | undefined;
    inlineSong?: boolean;
    closeHref?: string;
    onClose: () => void;
  }

  let {
    open,
    title,
    text,
    path,
    library,
    format,
    inlineSong = false,
    closeHref,
    onClose,
  }: Props = $props();

  const fields = $derived(
    open ? extractSongMetadataFields(path ?? "", text ?? "", format) : [],
  );
  const detectedFormat = $derived(
    format ?? (path ? songFormat(path, text) : undefined),
  );
  const fileName = $derived(path?.split("/").at(-1) ?? "");
  const folderPath = $derived(path ? parentFolder(path) : "");
  const songHref = $derived(
    library && path ? librarySongHref(library, path) : undefined,
  );
  const folderHref = $derived(
    library && path ? libraryFileParentHref(library, path) : undefined,
  );
  const libraryHref = $derived(
    library ? libraryFolderHref(library, "") : undefined,
  );

  function metadataLabel(name: string): string {
    switch (name) {
      case "title":
        return m.title();
      case "subtitle":
        return m.subtitle();
      case "artist":
        return m.artist();
      case "key":
        return m.key();
      case "capo":
        return m.capo();
      case "tempo":
        return m.tempo();
      case "time":
        return m.time();
      case "copyright":
        return m.copyright();
      case "ccli":
        return m.ccli();
      case "lyricist":
        return m.lyricist();
      case "comments":
        return m.comments();
      default:
        return name
          .replace(/([a-z])([A-Z])/gu, "$1 $2")
          .replace(/[_-]+/gu, " ")
          .replace(/^./u, (letter) => letter.toUpperCase());
    }
  }
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- links are resolved by library-routes helpers -->
{#snippet row(label: string, value: string, href?: string | undefined)}
  <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1">
    <dt class="text-xs font-medium text-neutral-500 dark:text-neutral-400">
      {label}
    </dt>
    <dd
      class="min-w-0 whitespace-pre-line break-words text-sm text-neutral-900 dark:text-neutral-100"
    >
      {#if href}
        <a
          class="rounded-sm text-brand-700 underline decoration-brand-300 underline-offset-2 hover:text-brand-800 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-brand-300 dark:decoration-brand-700 dark:hover:text-brand-200"
          {href}
        >
          {value}
        </a>
      {:else}
        {value}
      {/if}
    </dd>
  </div>
{/snippet}

<Drawer
  closeLabel={m.close()}
  {open}
  title={`${m.songMetadata()} — ${title}`}
  {closeHref}
  {onClose}
>
  <div class="grid gap-6">
    <section>
      <h3
        class="mb-3 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
      >
        {m.fileDetails()}
      </h3>
      <dl class="grid gap-3">
        {#if inlineSong}
          {@render row(m.fileName(), m.inlineSong())}
        {:else if fileName}
          {@render row(m.fileName(), fileName, songHref)}
        {/if}
        {#if path}
          {@render row(m.path(), folderPath || "/", folderHref)}
        {/if}
        {#if library}
          {@render row(
            m.library(),
            globalSearchIndex.libraryNames[library] ?? library,
            libraryHref,
          )}
        {/if}
        {#if detectedFormat}
          {@render row(m.format(), detectedFormat)}
        {/if}
      </dl>
    </section>

    <section>
      <h3
        class="mb-3 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
      >
        {m.metadata()}
      </h3>
      <dl class="grid gap-3">
        {#each fields as field (field.name)}
          {@render row(metadataLabel(field.name), field.value)}
        {/each}
      </dl>
    </section>
  </div>
</Drawer>
