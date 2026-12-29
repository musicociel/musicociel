<script lang="ts" generics="T">
  import type { Snippet } from "svelte";
  import Button from "./Button.svelte";

  interface PagedListState<T> {
    q: string;
    setQuery(query: string): void;
    error: unknown;
    items: T[];
    loading: boolean;
    total: number;
    hasMore: boolean;
    loadMore(): Promise<void>;
  }

  interface Props<T> {
    list: PagedListState<T>;
    placeholder: string;
    emptyText: string;
    loadingText: string;
    errorText: string;
    loadMoreText: string;
    formatSummary: (shown: number, total: number) => string;
    key: (item: T) => string;
    row: Snippet<[T]>;
  }

  let {
    list,
    placeholder,
    emptyText,
    loadingText,
    errorText,
    loadMoreText,
    formatSummary,
    key,
    row,
  }: Props<T> = $props();
</script>

<div class="grid min-w-0 gap-3">
  <label class="grid min-w-0">
    <span class="sr-only">{placeholder}</span>
    <input
      type="search"
      aria-label={placeholder}
      {placeholder}
      value={list.q}
      oninput={(event) => list.setQuery(event.currentTarget.value)}
      class="min-h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
    />
  </label>

  {#if list.error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {errorText}
    </p>
  {/if}

  {#if list.items.length === 0 && list.loading}
    <p class="text-sm text-neutral-500">{loadingText}</p>
  {:else if list.items.length === 0}
    <p class="text-sm text-neutral-500">{emptyText}</p>
  {:else}
    <ul class="grid min-w-0 gap-2">
      {#each list.items as item (key(item))}
        <li>{@render row(item)}</li>
      {/each}
    </ul>
  {/if}

  <div class="flex flex-wrap items-center justify-between gap-2">
    <p class="text-xs text-neutral-500">
      {formatSummary(list.items.length, list.total)}
    </p>
    {#if list.hasMore}
      <Button
        size="sm"
        variant="secondary"
        disabled={list.loading}
        onclick={() => void list.loadMore()}
      >
        {list.loading ? loadingText : loadMoreText}
      </Button>
    {/if}
  </div>
</div>
