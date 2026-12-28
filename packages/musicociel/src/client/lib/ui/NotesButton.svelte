<script lang="ts">
  import StickyNote from "@lucide/svelte/icons/sticky-note";
  import { ANNOTATION_TYPES, type AnnotationType } from "@musicociel/format";
  import { untrack } from "svelte";
  import { notesPath, type NotesLayer } from "../annotation-store.js";
  import {
    transposeNoteChord,
    type NoteItem,
    type SongNotes,
  } from "../notes.svelte.js";
  import * as m from "../paraglide/messages.js";
  import Alert from "./Alert.svelte";
  import Button from "./Button.svelte";
  import Field from "./Field.svelte";
  import Menu from "./Menu.svelte";
  import Modal from "./Modal.svelte";
  import { inputClass } from "./field-classes.js";
  import { menuItemClass, menuTriggerClass } from "./menu-classes.js";

  let { notes }: { notes: SongNotes } = $props();

  const layers: NotesLayer[] = ["personal", "group"];
  const typeLabel: Record<AnnotationType, () => string> = {
    note: m.noteNote,
    highlight: m.noteHighlight,
    mark: m.noteMark,
    chord: m.noteChord,
  };
  const layerLabel: Record<NotesLayer, () => string> = {
    personal: m.notesPersonal,
    group: m.notesGroup,
  };

  const path = $derived.by(() => {
    const target = notes.target();
    return target ? notesPath(target) : "";
  });
  $effect(() => {
    void path;
    untrack(() => void notes.load());
  });

  let type = $state<AnnotationType>("note");
  let text = $state("");
  let chord = $state("");
  let replaces = $state("");
  let word = $state("");
  let library = $state("");

  const words = $derived(
    [...(notes.draft?.line.text.matchAll(/\S+/gu) ?? [])].map((match) => ({
      value: `${match.index}:${match.index + match[0].length}`,
      label: match[0],
    })),
  );
  const chords = $derived([
    ...new Set(
      (notes.draft?.line.source.segments ?? []).flatMap((segment) =>
        segment.chord ? [segment.chord] : [],
      ),
    ),
  ]);

  function display(value: string) {
    return transposeNoteChord(value, notes.draft?.transposition ?? 0);
  }

  $effect.pre(() => {
    const draft = notes.draft;
    untrack(() => {
      const item = draft?.item;
      type = item?.annotation.type ?? "note";
      text = item?.annotation.text ?? "";
      chord = display(item?.annotation.chord ?? "");
      replaces = item?.annotation.replaces ?? "";
      word = item && item.end > item.start ? `${item.start}:${item.end}` : "";
      if (word && !words.some(({ value }) => value === word)) word = "";
      library = "";
    });
  });

  function save(event: Event) {
    event.preventDefault();
    const [start, end] = word.split(":").map(Number);
    void notes.save({
      type,
      text,
      chord,
      replaces,
      ...(word ? { range: { start: start!, end: end! } } : {}),
      library,
    });
  }

  function describe(item: NoteItem) {
    const { annotation } = item;
    return (
      annotation.text ??
      (annotation.chord
        ? transposeNoteChord(annotation.chord, 0)
        : annotation.anchor.quote?.exact) ??
      typeLabel[annotation.type]()
    );
  }

  const count = $derived(notes.items.length);
  const draftItem = $derived(notes.draft?.item);
</script>

{#if notes.target()}
  <Menu
    label={m.notes()}
    class={`${menuTriggerClass} gap-1 px-1 ${count ? "" : "max-sm:hidden"}`}
    panelClass="right-0 w-72 max-w-[90vw] gap-1 p-2 max-h-[70vh] overflow-y-auto"
    data-testid="notes-button"
  >
    {#snippet trigger()}
      <StickyNote size={20} aria-hidden="true" />
      {#if count}
        <span
          class="rounded-full bg-amber-200 px-1.5 text-xs font-semibold text-amber-950"
          data-testid="notes-count"
        >
          {count}
        </span>
      {/if}
    {/snippet}
    <button
      type="button"
      class={menuItemClass}
      onclick={() => notes.startAnnotating()}
    >
      {m.noteAdd()}
    </button>
    {#if count}
      <div class="flex flex-wrap gap-x-4 px-3 text-sm">
        {#each layers as layer (layer)}
          <label class="flex min-h-10 items-center gap-2">
            <input
              type="checkbox"
              checked={notes.isShown(layer)}
              onchange={() => notes.toggle(layer)}
            />
            {layerLabel[layer]()}
          </label>
        {/each}
      </div>
      <div class="flex flex-wrap gap-x-4 px-3 text-sm">
        {#each ANNOTATION_TYPES as value (value)}
          {#if notes.items.some((item) => item.annotation.type === value)}
            <label class="flex min-h-10 items-center gap-2">
              <input
                type="checkbox"
                checked={notes.isShown(value)}
                onchange={() => notes.toggle(value)}
              />
              {typeLabel[value]()}
            </label>
          {/if}
        {/each}
      </div>
      <ul
        class="grid gap-1 border-t border-neutral-200 pt-1 dark:border-neutral-700"
      >
        {#each notes.items as item (item.annotation.id)}
          <li class="grid gap-1 px-3 py-1 text-sm" data-testid="note-item">
            <span class="break-words">{describe(item)}</span>
            <span class="text-xs text-neutral-600 dark:text-neutral-300">
              {layerLabel[item.file.layer]()} · {typeLabel[
                item.annotation.type
              ]()} ·
              {item.line
                ? (item.annotation.anchor.label ?? "")
                : m.noteDetached()}
            </span>
            {#if item.file.writable}
              <span class="flex flex-wrap gap-1">
                {#if item.line}
                  <Button
                    variant="secondary"
                    size="sm"
                    onclick={() => notes.edit(item.annotation.id)}
                  >
                    {m.edit()}
                  </Button>
                {:else}
                  <Button
                    variant="secondary"
                    size="sm"
                    onclick={() => notes.startAnnotating(item)}
                  >
                    {m.noteReplace()}
                  </Button>
                {/if}
                <Button
                  variant="ghost"
                  size="sm"
                  onclick={() => void notes.remove(item)}
                >
                  {m.delete()}
                </Button>
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </Menu>
{/if}

{#if notes.annotating}
  <div
    class="fixed inset-x-0 bottom-20 z-[100] mx-auto flex w-fit max-w-[95vw] items-center gap-3 rounded-full bg-neutral-900 py-1 pr-1 pl-4 text-sm text-white shadow-xl dark:bg-neutral-100 dark:text-neutral-900"
    role="status"
  >
    {m.noteChooseLine()}
    <button
      type="button"
      class="min-h-10 rounded-full px-3 font-semibold"
      onclick={() => notes.cancel()}
    >
      {m.cancel()}
    </button>
  </div>
{/if}

{#if notes.draft}
  <Modal
    title={draftItem ? m.noteEdit() : m.noteAdd()}
    onClose={() => notes.cancel()}
  >
    <form class="grid gap-3" onsubmit={save}>
      <p class="truncate text-sm text-neutral-600 dark:text-neutral-300">
        {notes.draft.line.text}
      </p>
      <Field label={m.noteType()}>
        <select class={inputClass} bind:value={type}>
          {#each ANNOTATION_TYPES as value (value)}
            <option {value}>{typeLabel[value]()}</option>
          {/each}
        </select>
      </Field>
      {#if type === "chord"}
        <Field label={m.noteChord()}>
          <input class={inputClass} bind:value={chord} required />
        </Field>
        {#if chords.length}
          <Field label={m.noteReplaces()}>
            <select class={inputClass} bind:value={replaces}>
              <option value="">{m.noteReplacesNothing()}</option>
              {#each chords as value (value)}
                <option {value}>{display(value)}</option>
              {/each}
            </select>
          </Field>
        {/if}
      {:else}
        <Field label={m.noteText()}>
          <textarea
            class={`${inputClass} py-2`}
            rows="3"
            bind:value={text}
            required={type === "note"}></textarea>
        </Field>
      {/if}
      {#if words.length > 1}
        <Field label={m.noteOn()}>
          <select class={inputClass} bind:value={word}>
            <option value="">{m.noteWholeLine()}</option>
            {#each words as option (option.value)}
              <option value={option.value}>{option.label}</option>
            {/each}
          </select>
        </Field>
      {/if}
      {#if !draftItem && notes.destinations.length}
        <Field label={m.noteSaveIn()}>
          <select class={inputClass} bind:value={library}>
            <option value="">{m.notesPersonal()}</option>
            {#each notes.destinations as destination (destination.library)}
              <option value={destination.library}>
                {m.notesGroupIn({ library: destination.name })}
              </option>
            {/each}
          </select>
        </Field>
      {/if}
      {#if notes.error}
        <Alert variant="error">{notes.error}</Alert>
      {/if}
      <div class="flex flex-wrap justify-end gap-2">
        {#if draftItem}
          <Button variant="danger" onclick={() => void notes.remove(draftItem)}>
            {m.delete()}
          </Button>
        {/if}
        <Button variant="secondary" onclick={() => notes.cancel()}>
          {m.cancel()}
        </Button>
        <Button type="submit">{m.save()}</Button>
      </div>
    </form>
  </Modal>
{/if}
