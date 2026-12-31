<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import { Save, X } from "@lucide/svelte";
  import { metadata, type ChordProSong } from "@musicociel/chordpro";
  import { storedChordNameStyle } from "#lib/chord-style";
  import {
    canConvertSongFormat,
    contentFormat,
    convertSong,
    type Conversion,
  } from "#lib/song-convert";
  import { songTemplate } from "#lib/song-templates";
  import * as m from "#lib/paraglide/messages.js";
  import SongHeaderSubline from "#lib/SongHeaderSubline.svelte";
  import {
    notationForChordNameStyle,
    type ChordNameStyle,
  } from "#lib/song-layout";
  import SongText from "#lib/SongText.svelte";
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import { navigationClick } from "@musicociel/ui/navigation-click.js";
  import ConversionWarnings from "#lib/ui/ConversionWarnings.svelte";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import SegmentedControl from "@musicociel/ui/SegmentedControl.svelte";
  import SongFormatSelect from "#lib/ui/SongFormatSelect.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";
  import type { SongFormat } from "../../core/index.js";
  import { installUnsavedGuard } from "./unsaved-guard.js";

  interface Props {
    source: string;
    format: SongFormat;
    creating?: boolean;
    templateTitle?: string;
    onConvert: (content: string, format: SongFormat) => void;
    notice?: string;
    onSourceChange: (source: string) => void;
    song: ChordProSong;
    previewTitle: string;
    dirty: boolean;
    allowLeave: () => boolean;
    canEdit: boolean;
    loading?: boolean;
    error?: string;
    saveDisabled?: boolean;
    onSave: () => void;
    closeHref: string;
    onClose?: () => void;
    heading: Snippet;
    actions?: Snippet;
  }

  let {
    source,
    format,
    creating = false,
    templateTitle,
    onConvert,
    notice = "",
    onSourceChange,
    song,
    previewTitle,
    dirty,
    allowLeave,
    canEdit,
    loading = false,
    error = "",
    saveDisabled = false,
    onSave,
    closeHref,
    onClose,
    heading,
    actions,
  }: Props = $props();

  let editorView = $state("source");
  let chordNames = $state<ChordNameStyle>("source");
  const editorViewOptions = [
    { value: "source", label: m.source() },
    { value: "preview", label: m.preview() },
  ];

  let conversion = $state.raw<Conversion & { previous: string }>();
  let conversionError = $state("");

  function templateFor(target: SongFormat | undefined): string {
    return songTemplate(target, templateTitle);
  }

  function convert(target: SongFormat) {
    conversionError = "";
    if (creating && source === templateFor(format)) {
      conversion = undefined;
      onConvert(templateFor(target), target);
      return;
    }
    if (!canConvertSongFormat(target) || !canConvertSongFormat(format)) {
      conversionError = m.conversionFailed();
      return;
    }
    // Converting back an untouched result restores the text without any loss.
    if (
      conversion &&
      source === conversion.content &&
      target === contentFormat(conversion.previous)
    ) {
      onConvert(conversion.previous, target);
      conversion = undefined;
      return;
    }
    try {
      const result = convertSong(source, target);
      conversion = { ...result, previous: source };
      onConvert(result.content, target);
    } catch {
      conversionError = m.conversionFailed();
    }
  }

  installUnsavedGuard(
    () => dirty,
    m.confirmLeaveEditor(),
    () => allowLeave(),
  );

  onMount(() => {
    chordNames = storedChordNameStyle();
  });
</script>

<div class="flex h-dvh min-h-0 flex-col">
  <PageHeader>
    {@render heading()}
    {#if dirty}
      <span
        class="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-300"
        role="status"
        aria-label={m.unsavedChanges()}
        title={m.unsavedChanges()}
      >
        <span class="hidden sm:inline">{m.unsavedChanges()}</span>
        <span
          class="inline-block size-2 rounded-full bg-amber-500 sm:hidden"
          aria-hidden="true"
        ></span>
      </span>
    {/if}
    <div class="ml-auto flex shrink-0 items-center gap-0.5">
      {@render actions?.()}
      <!-- eslint-disable svelte/no-navigation-without-resolve -->
      <a
        class="inline-flex h-8 min-h-8 w-8 min-w-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
        href={closeHref}
        aria-label={m.closeEditor()}
        title={m.closeEditor()}
        onclick={(event) => {
          if (!onClose) return;
          navigationClick(event, onClose);
        }}
      >
        <X size={18} aria-hidden="true" />
      </a>
      <!-- eslint-enable svelte/no-navigation-without-resolve -->
      <Button size="sm" icon={Save} disabled={saveDisabled} onclick={onSave}>
        <span class="hidden sm:inline">{m.save()}</span>
        <span class="sr-only sm:hidden">{m.save()}</span>
      </Button>
      <MoreMenu />
    </div>
  </PageHeader>

  {#if canEdit}
    <div class="grid shrink-0 gap-2 px-3 pt-2 md:px-4">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        {#if creating}
          <SongFormatSelect
            value={format}
            onChange={convert}
            disabled={loading}
            includeNotation
          />
        {:else if canConvertSongFormat(format)}
          <SongFormatSelect
            value={format}
            onChange={convert}
            disabled={loading}
          />
        {:else}
          <span
            class="inline-flex min-h-8 items-center rounded-md border border-neutral-200 px-2 text-xs font-medium text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
          >
            {format === "abc" ? m.formatABC() : m.formatNWCTXT()}
          </span>
        {/if}
        {#if notice}
          <p class="text-xs text-neutral-500" role="status">{notice}</p>
        {/if}
      </div>
      <ConversionWarnings warnings={conversion?.warnings ?? []} />
      {#if conversionError}
        <Alert>{conversionError}</Alert>
      {/if}
    </div>
    <div
      class="flex shrink-0 justify-center px-3 py-1 md:hidden"
      data-editor-tabs
    >
      <SegmentedControl
        ariaLabel={m.preview()}
        options={editorViewOptions}
        value={editorView}
        onChange={(value) => (editorView = value)}
      />
    </div>
  {/if}
  <div class="relative min-h-0 flex-1">
    <StatusOverlay loadingText={m.loading()} {loading} {error} />
    {#if canEdit}
      <div
        class="grid h-full min-h-0 gap-3 overflow-hidden p-3 md:grid-cols-2 md:p-4"
      >
        <section
          class={`min-h-0 flex-col ${
            editorView === "source" ? "flex" : "hidden"
          } md:flex`}
        >
          <label class="sr-only" for="chordpro-source">{m.source()}</label>
          <textarea
            id="chordpro-source"
            value={source}
            spellcheck="false"
            oninput={(event) => onSourceChange(event.currentTarget.value)}
            class="min-h-0 flex-1 resize-none rounded-lg border border-neutral-200 bg-white p-3 font-mono text-sm leading-6 text-neutral-900 shadow-sm focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
          ></textarea>
        </section>
        <section
          class={`min-h-0 flex-col ${
            editorView === "preview" ? "flex" : "hidden"
          } md:flex`}
        >
          <h2
            class="mb-2 shrink-0 text-xs font-semibold uppercase tracking-wide text-neutral-500"
          >
            {m.preview()}
          </h2>
          <div
            class="min-h-0 flex-1 overflow-auto rounded-lg border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div
              class="border-b border-neutral-100 px-3 py-2 dark:border-neutral-800"
              data-editor-preview-header
            >
              <h3 class="break-words text-sm font-semibold">{previewTitle}</h3>
              <SongHeaderSubline
                {song}
                artist={metadata(song).artist}
                class="text-xs text-neutral-500 dark:text-neutral-400"
              />
            </div>
            <SongText
              {song}
              showScore
              displayNotation={notationForChordNameStyle(chordNames)}
            />
          </div>
        </section>
      </div>
    {/if}
  </div>
</div>
