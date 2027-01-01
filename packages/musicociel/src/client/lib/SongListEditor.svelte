<script lang="ts">
  import { formatSongKey } from "#lib/chord-style";
  import { startRowDrag } from "#lib/drag-reorder";
  import {
    CirclePlay,
    FileCode2,
    FileInput,
    FilePlus2,
    GripVertical,
    MessageSquare,
    MoreHorizontal,
    MoveDown,
    MoveUp,
    Pencil,
    Search,
    Settings2,
    Trash2,
  } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { type ChordNameStyle } from "#lib/song-layout";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  export interface SongListItem {
    id: string;
    title: string;
    artist?: string;
    key?: string;
    capo?: number;
    comment?: string;
    libraryLabel?: string;
    isInline?: boolean;
    isActive?: boolean;
    isLive?: boolean;
    canMakeCurrent?: boolean;
  }

  interface Props {
    items: SongListItem[];
    chordNames: ChordNameStyle;
    canEdit?: boolean;
    disabled?: boolean;
    menuIdPrefix?: string;
    emptyText?: string;
    onSelect: (id: string, index: number) => void;
    onMakeCurrent?: (id: string, index: number) => void;
    onPlayFromHere?: (id: string, index: number) => void;
    onEditOptions?: (id: string, index: number) => void;
    onEditInline?: (id: string, index: number) => void;
    onConvertToInline?: (id: string, index: number) => void;
    onMove?: (id: string, toIndex: number) => void;
    onRemove?: (id: string, index: number) => void;
    onAddSong?: () => void;
    onAddInlineSong?: () => void;
  }

  let {
    items,
    chordNames,
    canEdit = false,
    disabled = false,
    menuIdPrefix = "song-list-menu",
    emptyText,
    onSelect,
    onMakeCurrent,
    onPlayFromHere,
    onEditOptions,
    onEditInline,
    onConvertToInline,
    onMove,
    onRemove,
    onAddSong,
    onAddInlineSong,
  }: Props = $props();

  let openMenuIndex = $state<number | undefined>(undefined);

  let list = $state<HTMLElement>();
  let drag = $state<{ id: string; to?: number }>();
  let cancelDrag: (() => void) | undefined;

  const reorderable = $derived(
    canEdit && !disabled && Boolean(onMove) && items.length > 1,
  );
  const dragFrom = $derived(items.findIndex((item) => item.id === drag?.id));

  function dropMarker(index: number) {
    const to = drag?.to;
    if (to === undefined || dragFrom < 0 || to === dragFrom || index !== to) {
      return undefined;
    }
    return to < dragFrom ? "before" : "after";
  }

  function startDrag(event: PointerEvent, id: string) {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    closeMenu();
    drag = { id };
    cancelDrag = startRowDrag(event, {
      rows: () => [...(list?.querySelectorAll<HTMLElement>(".plan-row") ?? [])],
      from: () =>
        reorderable ? items.findIndex((item) => item.id === id) : -1,
      onTarget: (to) => (drag = { id, to }),
      onDrop: (to) => {
        if (items.findIndex((item) => item.id === id) !== to) onMove?.(id, to);
      },
      onEnd: () => (drag = undefined),
    });
  }

  $effect(() => () => cancelDrag?.());

  function menuId(index: number) {
    return `${menuIdPrefix}-${index}`;
  }

  function closeMenu(index = openMenuIndex) {
    if (index === undefined) return;
    const menu = document.getElementById(menuId(index)) as
      (HTMLElement & { hidePopover?: () => void }) | null;
    if (menu?.matches(":popover-open")) menu.hidePopover?.();
    if (openMenuIndex === index) openMenuIndex = undefined;
  }

  function toggleMenu(event: MouseEvent, index: number) {
    const trigger = event.currentTarget as HTMLElement | null;
    const menu = document.getElementById(menuId(index)) as
      | (HTMLElement & {
          showPopover?: () => void;
          hidePopover?: () => void;
        })
      | null;
    if (!trigger || !menu) return;
    if (openMenuIndex === index && menu.matches(":popover-open")) {
      closeMenu(index);
      return;
    }
    closeMenu();
    menu.showPopover?.();
    const triggerRect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(
      margin,
      Math.min(
        triggerRect.right - menuRect.width,
        window.innerWidth - menuRect.width - margin,
      ),
    );
    const fitsBelow =
      triggerRect.bottom + 4 + menuRect.height <= window.innerHeight - margin;
    const top = fitsBelow
      ? triggerRect.bottom + 4
      : Math.max(margin, triggerRect.top - menuRect.height - 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    openMenuIndex = index;
  }
  $effect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || openMenuIndex === undefined) return;
      const trigger = document.querySelector<HTMLElement>(
        `[aria-controls="${menuId(openMenuIndex)}"]`,
      );
      closeMenu();
      trigger?.focus();
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  });
</script>

<svelte:window
  onpointerdown={(event) => {
    if (openMenuIndex === undefined) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(`#${menuId(openMenuIndex)}`) ||
      target?.closest(`[aria-controls="${menuId(openMenuIndex)}"]`)
    ) {
      return;
    }
    closeMenu();
  }}
/>

<section class="grid gap-2">
  <div class="flex items-center justify-between gap-2">
    <h2
      class="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
    >
      {m.songs()}
    </h2>
    <Badge>{items.length}</Badge>
  </div>

  {#if items.length}
    <div class="grid gap-2" bind:this={list}>
      {#each items as item, index (item.id)}
        <article
          class={`plan-row relative flex min-h-[52px] min-w-0 items-center gap-1 rounded-lg border px-2 py-1.5 data-[dragging=true]:opacity-60 data-[dragging=true]:ring-2 data-[dragging=true]:ring-brand-500 data-[drop]:before:absolute data-[drop]:before:inset-x-0 data-[drop]:before:h-1 data-[drop]:before:rounded-full data-[drop]:before:bg-brand-600 data-[drop=after]:before:-bottom-1.5 data-[drop=before]:before:-top-1.5 md:gap-2 md:px-2.5 ${
            item.isActive
              ? "border-brand-300 bg-brand-50/70 dark:border-brand-800 dark:bg-brand-950/60"
              : "border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900"
          }`}
          data-live={item.isLive ? "true" : "false"}
          data-inline={item.isInline ? "true" : "false"}
          data-setlist-entry={item.id}
          data-dragging={drag?.to !== undefined && drag.id === item.id
            ? "true"
            : undefined}
          data-drop={dropMarker(index)}
        >
          {#if reorderable}
            <!-- Pointer-only: keyboard users reorder with Move up/down. -->
            <span
              class="-my-1.5 -ml-1 flex w-7 shrink-0 cursor-grab touch-none select-none items-center justify-center self-stretch text-neutral-400 [-webkit-touch-callout:none] dark:text-neutral-500"
              data-drag-handle
              aria-hidden="true"
              title={m.dragToReorder()}
              onpointerdown={(event) => startDrag(event, item.id)}
              oncontextmenu={(event) => event.preventDefault()}
            >
              <GripVertical size={18} />
            </span>
          {/if}
          <button
            type="button"
            class="min-w-0 flex-1 text-left"
            aria-current={item.isActive ? "true" : undefined}
            onclick={() => onSelect(item.id, index)}
          >
            <span class="flex min-w-0 items-center gap-1.5">
              <span
                class="truncate text-sm font-semibold hover:text-brand-800 dark:hover:text-brand-200"
              >
                {item.title}
              </span>
              {#if item.isInline}
                <Badge variant="brand">
                  <span class="inline-flex items-center gap-1">
                    <FileCode2 size={11} aria-hidden="true" />
                    {m.inlineSong()}
                  </span>
                </Badge>
              {:else if item.libraryLabel}
                <Badge variant="neutral">{item.libraryLabel}</Badge>
              {/if}
            </span>
            {#if item.artist}
              <span
                class="block truncate text-[11px] text-neutral-500 dark:text-neutral-400"
              >
                {item.artist}
              </span>
            {/if}
            {#if item.comment}
              <span
                class="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-neutral-600 dark:text-neutral-300"
              >
                <MessageSquare
                  size={11}
                  class="shrink-0 opacity-70"
                  aria-hidden="true"
                />
                <span class="truncate">{item.comment}</span>
              </span>
            {/if}
          </button>

          {#if item.key}
            <Badge variant="brand">
              {formatSongKey(item.key, chordNames)}
            </Badge>
          {/if}
          {#if item.capo !== undefined}
            <span
              class="hidden shrink-0 text-[11px] text-neutral-500 sm:inline dark:text-neutral-400"
            >
              {m.capo()}
              {item.capo}
            </span>
          {/if}
          {#if item.isLive}
            <span
              class="size-2 shrink-0 rounded-full bg-brand-600"
              title={m.live()}
              aria-label={m.live()}
            ></span>
          {/if}

          {#if (item.canMakeCurrent && onMakeCurrent) || onPlayFromHere || canEdit}
            <div class="hidden shrink-0 items-center gap-1 md:flex">
              {#if item.canMakeCurrent && onMakeCurrent}
                <IconButton
                  icon={CirclePlay}
                  label={m.makeCurrent()}
                  {disabled}
                  onclick={() => onMakeCurrent(item.id, index)}
                />
              {/if}
              {#if onPlayFromHere}
                <IconButton
                  icon={CirclePlay}
                  label={m.playFromHere()}
                  {disabled}
                  onclick={() => onPlayFromHere(item.id, index)}
                />
              {/if}
              {#if canEdit && item.isInline && onEditInline}
                <IconButton
                  icon={Pencil}
                  label={m.editInlineSong()}
                  {disabled}
                  onclick={() => onEditInline(item.id, index)}
                />
              {/if}
              {#if canEdit && !item.isInline && onConvertToInline}
                <IconButton
                  icon={FileInput}
                  label={m.convertToInline()}
                  {disabled}
                  onclick={() => onConvertToInline(item.id, index)}
                />
              {/if}
              {#if canEdit && onEditOptions}
                <IconButton
                  icon={Settings2}
                  label={m.entryOptions()}
                  {disabled}
                  onclick={() => onEditOptions(item.id, index)}
                />
              {/if}
              {#if canEdit && onMove}
                <IconButton
                  icon={MoveUp}
                  label={m.moveUp()}
                  disabled={disabled || index === 0}
                  onclick={() => onMove(item.id, index - 1)}
                />
                <IconButton
                  icon={MoveDown}
                  label={m.moveDown()}
                  disabled={disabled || index === items.length - 1}
                  onclick={() => onMove(item.id, index + 1)}
                />
              {/if}
              {#if canEdit && onRemove}
                <IconButton
                  icon={Trash2}
                  label={m.remove()}
                  {disabled}
                  onclick={() => onRemove(item.id, index)}
                />
              {/if}
            </div>

            <div class="shrink-0 md:hidden">
              <IconButton
                icon={MoreHorizontal}
                label={m.actions()}
                controls={menuId(index)}
                onclick={(event) => toggleMenu(event, index)}
              />
              <div
                id={menuId(index)}
                popover="manual"
                class="plan-actions-popover fixed z-50 m-0 grid w-56 max-h-[calc(100dvh-1rem)] gap-1 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
              >
                {#if item.canMakeCurrent && onMakeCurrent}
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                    {disabled}
                    onclick={() => {
                      closeMenu(index);
                      onMakeCurrent(item.id, index);
                    }}
                  >
                    <CirclePlay size={18} aria-hidden="true" />
                    <span>{m.makeCurrent()}</span>
                  </button>
                {/if}
                {#if onPlayFromHere}
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                    {disabled}
                    onclick={() => {
                      closeMenu(index);
                      onPlayFromHere(item.id, index);
                    }}
                  >
                    <CirclePlay size={18} aria-hidden="true" />
                    <span>{m.playFromHere()}</span>
                  </button>
                {/if}
                {#if canEdit && item.isInline && onEditInline}
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                    {disabled}
                    onclick={() => {
                      closeMenu(index);
                      onEditInline(item.id, index);
                    }}
                  >
                    <Pencil size={18} aria-hidden="true" />
                    <span>{m.editInlineSong()}</span>
                  </button>
                {/if}
                {#if canEdit && !item.isInline && onConvertToInline}
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                    {disabled}
                    onclick={() => {
                      closeMenu(index);
                      onConvertToInline(item.id, index);
                    }}
                  >
                    <FileInput size={18} aria-hidden="true" />
                    <span>{m.convertToInline()}</span>
                  </button>
                {/if}
                {#if canEdit && onEditOptions}
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                    {disabled}
                    onclick={() => {
                      closeMenu(index);
                      onEditOptions(item.id, index);
                    }}
                  >
                    <Settings2 size={18} aria-hidden="true" />
                    <span>{m.entryOptionsMenu()}</span>
                  </button>
                {/if}
                {#if canEdit && onMove}
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                    disabled={disabled || index === 0}
                    onclick={() => {
                      closeMenu(index);
                      onMove(item.id, index - 1);
                    }}
                  >
                    <MoveUp size={18} aria-hidden="true" />
                    <span>{m.moveUp()}</span>
                  </button>
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-neutral-800 hover:bg-neutral-100 disabled:opacity-45 dark:text-neutral-100 dark:hover:bg-neutral-800"
                    disabled={disabled || index === items.length - 1}
                    onclick={() => {
                      closeMenu(index);
                      onMove(item.id, index + 1);
                    }}
                  >
                    <MoveDown size={18} aria-hidden="true" />
                    <span>{m.moveDown()}</span>
                  </button>
                {/if}
                {#if canEdit && onRemove}
                  <button
                    type="button"
                    class="flex min-h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-red-700 hover:bg-red-50 disabled:opacity-45 dark:text-red-300 dark:hover:bg-red-950/50"
                    {disabled}
                    onclick={() => {
                      closeMenu(index);
                      onRemove(item.id, index);
                    }}
                  >
                    <Trash2 size={18} aria-hidden="true" />
                    <span>{m.remove()}</span>
                  </button>
                {/if}
              </div>
            </div>
          {/if}
        </article>
      {/each}
    </div>
  {:else if emptyText}
    <p class="text-sm text-neutral-500 dark:text-neutral-400">{emptyText}</p>
  {/if}

  {#if canEdit && !disabled && (onAddSong || onAddInlineSong)}
    <div class="flex flex-wrap gap-2 pt-1">
      {#if onAddSong}
        <Button icon={Search} class="flex-1" onclick={onAddSong}>
          {m.addSong()}
        </Button>
      {/if}
      {#if onAddInlineSong}
        <Button variant="secondary" icon={FilePlus2} onclick={onAddInlineSong}>
          {m.createInlineSong()}
        </Button>
      {/if}
    </div>
  {/if}
</section>

<style>
  .plan-actions-popover[popover]:not(:popover-open) {
    display: none;
  }
</style>
