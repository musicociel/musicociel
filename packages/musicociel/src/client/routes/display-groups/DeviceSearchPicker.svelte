<script lang="ts">
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import * as m from "#lib/paraglide/messages.js";

  export interface DisplayDeviceSearchResult {
    id: string;
    code: string;
    label: string;
  }

  interface Props {
    label: string;
    exclude?: readonly string[];
    onPick: (device: DisplayDeviceSearchResult) => void;
  }

  let { label, exclude = [], onPick }: Props = $props();

  interface DeviceRow {
    device: DisplayDeviceSearchResult;
  }

  let query = $state("");
  let results = $state<DisplayDeviceSearchResult[]>([]);
  let searching = $state(false);
  let open = $state(false);
  let activeIndex = $state(-1);
  let searchRequest = 0;
  let searchTimeout: ReturnType<typeof setTimeout> | undefined;
  const componentId = $props.id();
  const listboxId = `device-picker-${componentId}`;

  async function search() {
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
      const params = new URLSearchParams({ q: text, offset: "0", limit: "8" });
      const response = await fetch(`/api/auth/devices?${params}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("device_search_failed");
      const page = (await response.json()) as { items?: DeviceRow[] };
      if (request !== searchRequest) return;
      results = (page.items ?? [])
        .map((row) => row.device)
        .filter((device) => !exclude.includes(device.id));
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
      void search();
    }, 200);
  }

  function pick(device: DisplayDeviceSearchResult) {
    onPick(device);
    query = "";
    results = [];
    searching = false;
    open = false;
    activeIndex = -1;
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
      pick(results[activeIndex] ?? results[0]!);
    } else if (event.key === "Escape") {
      open = false;
      activeIndex = -1;
    }
  }
</script>

<div class="relative min-w-0 flex-1">
  <input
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
      class="absolute z-30 mt-1 grid max-h-64 w-full overflow-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
    >
      <ul id={listboxId} role="listbox" aria-label={label}>
        {#each results as device, index (device.id)}
          <li role="presentation">
            <button
              id={`${listboxId}-option-${index}`}
              type="button"
              role="option"
              aria-selected={activeIndex === index}
              class="flex min-h-10 w-full flex-col justify-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-neutral-100 aria-selected:bg-brand-50 dark:hover:bg-neutral-800 dark:aria-selected:bg-brand-950"
              onmousedown={(event) => event.preventDefault()}
              onclick={() => pick(device)}
            >
              <span class="block truncate">{device.label}</span>
              <span
                class="block text-xs text-neutral-500 dark:text-neutral-400"
              >
                {device.code}
              </span>
            </button>
          </li>
        {/each}
      </ul>
      {#if searching}
        <p class="px-3 py-2 text-sm text-neutral-500">{m.loading()}</p>
      {:else if results.length === 0}
        <p class="px-3 py-2 text-sm text-neutral-500">{m.noResults()}</p>
      {/if}
    </div>
  {/if}
</div>
