<script lang="ts">
  import { onMount } from "svelte";
  import type { DirectoryEntry, DirectoryKind } from "@musicociel/auth";
  import * as m from "../paraglide/messages.js";
  import { PagedList } from "../paged-list.svelte.js";
  import { formatDirectoryDetails } from "../directory-details.js";
  import Button from "@musicociel/ui/Button.svelte";

  interface Props {
    kinds: readonly DirectoryKind[];
    scope?: string;
    exclude?: readonly string[];
    placeholder: string;
    onPick: (entry: DirectoryEntry) => void;
    disabledReason?: (entry: DirectoryEntry) => string | undefined;
  }

  let {
    kinds,
    scope,
    exclude = [],
    placeholder,
    onPick,
    disabledReason,
  }: Props = $props();
  const list = new PagedList<DirectoryEntry>(
    () =>
      `/api/auth/directory?kind=${encodeURIComponent(kinds.join(","))}${scope ? `&scope=${encodeURIComponent(scope)}` : ""}`,
    { limit: 10 },
  );
  let open = $state(false);
  let activeIndex = $state(-1);
  const componentId = $props.id();
  const listboxId = `subject-picker-${componentId}`;
  const visibleItems = $derived(
    list.items.filter((item) => !exclude.includes(item.subject)),
  );

  onMount(() => {
    void list.reload();
  });

  function pick(entry: DirectoryEntry) {
    if (disabledReason?.(entry)) return;
    onPick(entry);
    list.setQuery("");
    open = false;
    activeIndex = -1;
  }

  function restrictionReasonFor(entry: DirectoryEntry): string | undefined {
    return disabledReason?.(entry);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      open = false;
      activeIndex = -1;
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      open = true;
      activeIndex = Math.min(
        visibleItems.length - 1,
        Math.max(0, activeIndex + 1),
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      open = true;
      activeIndex = Math.max(0, activeIndex - 1);
      return;
    }
    if (event.key === "Enter" && open && activeIndex >= 0) {
      event.preventDefault();
      const item = visibleItems[activeIndex];
      if (item) pick(item);
    }
  }
</script>

<div class="relative min-w-0">
  <input
    type="search"
    role="combobox"
    aria-autocomplete="list"
    aria-label={placeholder}
    aria-expanded={open}
    aria-controls={listboxId || undefined}
    aria-activedescendant={activeIndex >= 0
      ? `${listboxId}-option-${activeIndex}`
      : undefined}
    {placeholder}
    value={list.q}
    onfocus={() => {
      open = true;
      void list.reload();
    }}
    oninput={(event) => {
      open = true;
      activeIndex = -1;
      list.setQuery(event.currentTarget.value);
    }}
    onkeydown={onKeydown}
    class="min-h-9 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
  />
  {#if open}
    <div
      class="absolute z-30 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
    >
      <ul id={listboxId} role="listbox" aria-label={placeholder}>
        {#each visibleItems as entry, index (`${entry.subject}`)}
          <li role="presentation">
            <button
              id={`${listboxId}-option-${index}`}
              type="button"
              role="option"
              aria-selected={activeIndex === index}
              aria-disabled={Boolean(restrictionReasonFor(entry))}
              disabled={Boolean(restrictionReasonFor(entry))}
              onmousedown={(event) => event.preventDefault()}
              onclick={() => pick(entry)}
              class="flex min-h-9 w-full flex-col items-start justify-center gap-1 rounded px-2 py-1 text-left text-sm hover:bg-neutral-100 aria-selected:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-60 dark:hover:bg-neutral-800 dark:aria-selected:bg-neutral-800"
            >
              <span
                class="flex w-full min-w-0 items-center justify-between gap-2"
              >
                <span class="min-w-0 truncate">{entry.name}</span>
                {#if formatDirectoryDetails(entry.details)}
                  <span class="min-w-0 truncate text-xs text-neutral-500">
                    {formatDirectoryDetails(entry.details)}
                  </span>
                {/if}
              </span>
              {#if restrictionReasonFor(entry)}
                <span class="text-xs text-amber-800 dark:text-amber-200">
                  {restrictionReasonFor(entry)}
                </span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
      {#if list.loading && visibleItems.length === 0}
        <p class="px-2 py-2 text-xs text-neutral-500">{m.loading()}</p>
      {:else if visibleItems.length === 0}
        <p class="px-2 py-2 text-xs text-neutral-500">{m.noResults()}</p>
      {/if}
      {#if list.hasMore}
        <Button
          size="sm"
          disabled={list.loading}
          onclick={() => void list.loadMore()}
        >
          {m.loadMore()}
        </Button>
      {/if}
    </div>
  {/if}
</div>
