<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import { searchSongsLimited } from "#lib/search";

  interface SongPickerOption {
    value: string;
    title: string;
    artist?: string;
    key?: string;
    detail?: string;
  }

  interface Props {
    songs: SongPickerOption[];
    value?: string;
    label: string;
    placeholder: string;
  }

  let { songs, value = $bindable(""), label, placeholder }: Props = $props();
  const inputId = `song-picker-${Math.random().toString(36).slice(2)}`;
  const listboxId = `${inputId}-listbox`;
  let query = $state("");
  let open = $state(false);
  let activeIndex = $state(-1);
  const results = $derived(searchSongsLimited(songs, query, 20));
  const selectedSong = $derived(songs.find((song) => song.value === value));
  const inputValue = $derived(open ? query : (selectedSong?.title ?? ""));

  function choose(song: SongPickerOption) {
    value = song.value;
    query = "";
    open = false;
    activeIndex = -1;
  }

  function handleInput(event: Event) {
    value = "";
    query = (event.currentTarget as HTMLInputElement).value;
    open = true;
    activeIndex = -1;
  }

  function handleFocus() {
    if (!open) {
      query = "";
      activeIndex = -1;
    }
    open = true;
  }

  function handleBlur() {
    window.setTimeout(() => {
      open = false;
    }, 100);
  }

  function activateOption(index: number) {
    activeIndex = index;
    requestAnimationFrame(() => {
      document
        .getElementById(`${listboxId}-option-${index}`)
        ?.scrollIntoView({ block: "nearest" });
    });
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      open = true;
      if (results.results.length)
        activateOption(Math.min(activeIndex + 1, results.results.length - 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      open = true;
      if (results.results.length)
        activateOption(
          activeIndex <= 0 ? results.results.length - 1 : activeIndex - 1,
        );
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      query = "";
      open = false;
      activeIndex = -1;
      return;
    }
    if (event.key === "Enter" && open && results.results[activeIndex]) {
      event.preventDefault();
      choose(results.results[activeIndex]!);
    }
  }
</script>

<div class="relative grid w-full min-w-0 gap-1">
  <label
    for={inputId}
    class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
  >
    {label}
  </label>
  <input
    id={inputId}
    role="combobox"
    aria-label={label}
    aria-autocomplete="list"
    aria-expanded={open}
    aria-controls={open ? listboxId : undefined}
    aria-activedescendant={open && results.results[activeIndex]
      ? `${listboxId}-option-${activeIndex}`
      : undefined}
    autocomplete="off"
    {placeholder}
    value={inputValue}
    onfocus={handleFocus}
    oninput={handleInput}
    onkeydown={handleKeydown}
    onblur={handleBlur}
    class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:placeholder:text-neutral-400"
  />

  {#if open}
    <div
      class="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-neutral-200 bg-white shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
    >
      <div
        id={listboxId}
        role="listbox"
        aria-label={label}
        class="max-h-72 overflow-y-auto p-1"
      >
        {#each results.results as song, index (song.value)}
          <button
            id={`${listboxId}-option-${index}`}
            type="button"
            role="option"
            aria-selected={activeIndex === index}
            tabindex="-1"
            onmousedown={(event) => event.preventDefault()}
            onclick={() => choose(song)}
            class={`grid min-h-12 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-3 py-2 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800 ${
              activeIndex === index ? "bg-brand-50 dark:bg-brand-950" : ""
            }`}
          >
            <span class="min-w-0 break-words font-medium">{song.title}</span>
            {#if song.key}
              <span
                class="row-span-2 rounded-md bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-800 dark:bg-brand-900 dark:text-brand-100"
              >
                {song.key}
              </span>
            {/if}
            <span
              class="min-w-0 break-words text-xs text-neutral-500 dark:text-neutral-400"
            >
              {song.artist ?? song.detail ?? ""}
            </span>
          </button>
        {:else}
          <p class="px-3 py-3 text-sm text-neutral-500 dark:text-neutral-400">
            {m.noSongsFound()}
          </p>
        {/each}
      </div>
      {#if results.remaining > 0}
        <p
          class="border-t border-neutral-200 px-3 py-2 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400"
        >
          {m.moreResults({ number: results.remaining })}
        </p>
      {/if}
    </div>
  {/if}
</div>
