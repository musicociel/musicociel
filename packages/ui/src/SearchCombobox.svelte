<script lang="ts">
  import { inputClass } from "./field-classes.js";

  export interface SearchComboboxItem {
    key: string;
    label: string;
    detail?: string;
  }

  interface Props {
    label: string;
    loadingLabel: string;
    noResultsLabel: string;
    search: (text: string) => Promise<SearchComboboxItem[]>;
    onPick: (item: SearchComboboxItem) => void;
    onQueryChange?: () => void;
    clearOnPick?: boolean;
    debounceMs?: number;
    query?: string;
  }

  let {
    label,
    loadingLabel,
    noResultsLabel,
    search,
    onPick,
    onQueryChange,
    clearOnPick = false,
    debounceMs = 200,
    query = $bindable(""),
  }: Props = $props();
  let results = $state<SearchComboboxItem[]>([]);
  let searching = $state(false);
  let open = $state(false);
  let activeIndex = $state(-1);
  let inputElement = $state<HTMLInputElement>();
  let searchRequest = 0;
  let searchTimeout: ReturnType<typeof setTimeout> | undefined;
  const componentId = $props.id();
  const listboxId = `search-combobox-${componentId}`;

  function positionDropdown(node: HTMLElement) {
    if (!inputElement) return;
    const inputRect = inputElement.getBoundingClientRect();
    const margin = 8;
    const gap = 4;
    const below = window.innerHeight - inputRect.bottom - gap - margin;
    const above = inputRect.top - gap - margin;
    const openBelow = below >= 96 || below >= above;
    const available = Math.max(80, Math.min(256, openBelow ? below : above));
    node.style.maxHeight = `${Math.floor(available)}px`;
    node.style.width = `${inputRect.width}px`;
    node.style.left = `${Math.max(
      margin,
      Math.min(inputRect.left, window.innerWidth - inputRect.width - margin),
    )}px`;
    const height = node.getBoundingClientRect().height;
    node.style.top = openBelow
      ? `${inputRect.bottom + gap}px`
      : `${Math.max(margin, inputRect.top - gap - height)}px`;
  }

  function floatingDropdown(node: HTMLElement) {
    const popover = node as HTMLElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    };
    try {
      popover.showPopover?.();
    } catch {
      // Already open or unsupported.
    }
    const position = () => positionDropdown(node);
    position();
    const visibilityObserver = inputElement
      ? new window.IntersectionObserver(
          ([entry]) => {
            if (!entry?.isIntersecting || entry.intersectionRatio < 0.5) {
              open = false;
              activeIndex = -1;
            }
          },
          { threshold: [0, 0.5, 1] },
        )
      : undefined;
    if (inputElement) visibilityObserver?.observe(inputElement);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      visibilityObserver?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      try {
        if (popover.matches(":popover-open")) popover.hidePopover?.();
      } catch {
        // Unsupported popover pseudo-class.
      }
    };
  }

  async function runSearch() {
    const text = query.trim();
    if (!text) {
      searchRequest += 1;
      results = [];
      searching = false;
      open = false;
      activeIndex = -1;
      return;
    }
    const request = ++searchRequest;
    searching = true;
    try {
      const items = await search(text);
      if (request !== searchRequest) return;
      results = items;
      activeIndex = -1;
      open = true;
    } catch {
      if (request === searchRequest) {
        results = [];
        open = true;
      }
    } finally {
      if (request === searchRequest) searching = false;
    }
  }

  function scheduleSearch() {
    if (searchTimeout) clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      searchTimeout = undefined;
      void runSearch();
    }, debounceMs);
  }

  function pick(item: SearchComboboxItem) {
    onPick(item);
    query = clearOnPick ? "" : item.label;
    results = [];
    searching = false;
    open = false;
    activeIndex = -1;
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        void runSearch();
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
      pick(results[activeIndex] ?? results[0]!);
    } else if (event.key === "Escape") {
      open = false;
      activeIndex = -1;
    }
  }
</script>

<div class="relative min-w-0 flex-1">
  <input
    bind:this={inputElement}
    class={`${inputClass} min-h-10 w-full`}
    type="search"
    role="combobox"
    aria-label={label}
    aria-autocomplete="list"
    aria-expanded={open}
    aria-controls={listboxId}
    aria-activedescendant={activeIndex >= 0
      ? `${listboxId}-option-${activeIndex}`
      : undefined}
    autocomplete="off"
    placeholder={label}
    bind:value={query}
    oninput={() => {
      open = false;
      activeIndex = -1;
      onQueryChange?.();
      scheduleSearch();
    }}
    onfocus={() => {
      if (query.trim()) scheduleSearch();
    }}
    onblur={() => {
      open = false;
      activeIndex = -1;
    }}
    onkeydown={keydown}
  />
  {#if open}
    <div
      popover="manual"
      class="fixed z-[130] m-0 grid max-h-64 overflow-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
      {@attach floatingDropdown}
    >
      <ul id={listboxId} role="listbox" aria-label={label}>
        {#each results as item, index (item.key)}
          <li role="presentation">
            <button
              id={`${listboxId}-option-${index}`}
              type="button"
              role="option"
              aria-selected={activeIndex === index}
              class="flex min-h-10 w-full flex-col justify-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-neutral-100 aria-selected:bg-brand-50 dark:hover:bg-neutral-800 dark:aria-selected:bg-brand-950"
              onmousedown={(event) => event.preventDefault()}
              onclick={() => pick(item)}
            >
              <span class="block truncate">{item.label}</span>
              {#if item.detail}
                <span
                  class="block text-xs text-neutral-500 dark:text-neutral-400"
                >
                  {item.detail}
                </span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
      {#if searching}
        <p class="px-3 py-2 text-sm text-neutral-500">{loadingLabel}</p>
      {:else if results.length === 0}
        <p class="px-3 py-2 text-sm text-neutral-500">{noResultsLabel}</p>
      {/if}
    </div>
  {/if}
</div>
