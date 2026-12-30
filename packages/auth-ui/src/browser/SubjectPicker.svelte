<script lang="ts">
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { authClient, subjectDisplayName, subjectSearchQuery } from "./api";
  import type { AuthUiMessages } from "./messages";

  interface DirectoryItem {
    subject: string;
    kind: string;
    name: string;
    details?: {
      stableId?: string;
    };
  }

  interface Props {
    label: string;
    kind?: string;
    scope?: string;
    selectedSubject?: string;
    onSelect: (item: DirectoryItem | undefined) => void;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let {
    label,
    kind,
    scope,
    selectedSubject = $bindable(""),
    onSelect,
    t,
  }: Props = $props();

  let query = $state("");
  let results = $state<DirectoryItem[]>([]);
  let searching = $state(false);
  let open = $state(false);
  let activeIndex = $state(-1);
  let searchRequest = 0;

  async function search() {
    const text = query.trim();
    if (!text) {
      searchRequest += 1;
      results = [];
      open = false;
      activeIndex = -1;
      return;
    }
    const request = ++searchRequest;
    searching = true;
    try {
      const pseudoQuery = subjectSearchQuery(query, t);
      const queries = [
        ...new Set(pseudoQuery === text ? [text] : [pseudoQuery, text]),
      ];
      const responses = await Promise.all(
        queries.map((q) =>
          authClient.directory({
            q,
            ...(kind ? { kind } : {}),
            ...(scope ? { scope } : {}),
            limit: 8,
          }),
        ),
      );
      if (request !== searchRequest) return;
      const seen: string[] = [];
      results = responses
        .flatMap((result) => result.items)
        .filter((item) => {
          if (seen.includes(item.subject)) return false;
          seen.push(item.subject);
          return true;
        })
        .slice(0, 8);
      activeIndex = -1;
      open = true;
    } catch {
      if (request === searchRequest) results = [];
    } finally {
      if (request === searchRequest) searching = false;
    }
  }

  function choose(item: DirectoryItem) {
    selectedSubject = item.subject;
    query = subjectDisplayName(item, t);
    results = [];
    open = false;
    activeIndex = -1;
    onSelect(item);
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        void search();
        return;
      }
      if (results.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      activeIndex =
        activeIndex < 0
          ? delta === 1
            ? 0
            : results.length - 1
          : (activeIndex + delta + results.length) % results.length;
    } else if (event.key === "Enter" && open && results.length > 0) {
      event.preventDefault();
      choose(results[activeIndex] ?? results[0]!);
    } else if (event.key === "Escape") {
      open = false;
      activeIndex = -1;
    }
  }
</script>

<div class="relative min-w-0 flex-1">
  <input
    class={`${inputClass} w-full`}
    role="combobox"
    aria-label={label}
    aria-expanded={open}
    aria-controls="subject-picker-listbox"
    autocomplete="off"
    placeholder={label}
    bind:value={query}
    oninput={() => {
      selectedSubject = "";
      onSelect(undefined);
      void search();
    }}
    onfocus={() => {
      if (query.trim()) void search();
    }}
    onkeydown={keydown}
  />
  {#if open && results.length > 0}
    <div
      id="subject-picker-listbox"
      role="listbox"
      aria-label={label}
      class="absolute z-20 mt-1 grid max-h-64 w-full overflow-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
    >
      {#each results as item (item.subject)}
        <button
          type="button"
          role="option"
          aria-selected={selectedSubject === item.subject}
          class={`rounded-md px-3 py-2 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800 ${activeIndex === results.indexOf(item) ? "bg-brand-50 dark:bg-brand-950" : ""}`}
          onclick={() => choose(item)}
        >
          <span class="block truncate">{subjectDisplayName(item, t)}</span>
          <span class="block text-xs text-neutral-500 dark:text-neutral-400">
            {item.details?.stableId
              ? `${item.details.stableId} · ${item.kind}`
              : item.kind}
          </span>
        </button>
      {/each}
    </div>
  {:else if open && query && !searching}
    <div
      class="absolute z-20 mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-500 dark:text-neutral-400 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
    >
      {t("noResults")}
    </div>
  {/if}
</div>
