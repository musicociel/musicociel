<script lang="ts">
  import { metadata, parse as parseChordPro } from "@musicociel/chordpro";
  import type {
    InlineLeadsheet,
    InlineLeadsheetType,
  } from "@musicociel/format";
  import { parseSong } from "../../core/index.js";
  import { songTemplate } from "#lib/song-templates";
  import * as m from "#lib/paraglide/messages.js";
  import SongSourceEditor from "./SongSourceEditor.svelte";

  interface Props {
    initialTitle?: string;
    initialLeadsheet?: InlineLeadsheet;
    closeHref: string;
    onClose: () => void;
    onSave: (values: {
      title: string | undefined;
      leadsheet: InlineLeadsheet;
    }) => void;
  }

  let { initialTitle, initialLeadsheet, closeHref, onClose, onSave }: Props =
    $props();

  // svelte-ignore state_referenced_locally
  const initial = {
    title: initialTitle ?? "",
    type: initialLeadsheet?.type ?? ("chordpro" as InlineLeadsheetType),
    content:
      initialLeadsheet?.content ??
      songTemplate("chordpro", m.newInlineSongTitle()),
  };
  let title = $state(initial.title);
  let type = $state<InlineLeadsheetType>(initial.type);
  let content = $state(initial.content);
  let saved = false;
  const dirty = $derived(
    title !== initial.title ||
      type !== initial.type ||
      content !== initial.content,
  );
  const parsed = $derived.by(() => {
    try {
      return { song: parseSong("", content, type), error: "" };
    } catch {
      return { song: parseChordPro(""), error: m.error() };
    }
  });
  const previewTitle = $derived(
    title.trim() || metadata(parsed.song).title || m.newInlineSongTitle(),
  );

  function save() {
    saved = true;
    onSave({
      title: title.trim() || undefined,
      leadsheet: { type, content },
    });
  }
</script>

<svelte:head>
  <title>{previewTitle} · {m.appName()}</title>
</svelte:head>

<SongSourceEditor
  source={content}
  format={type}
  creating={!initialLeadsheet}
  templateTitle={m.newInlineSongTitle()}
  onConvert={(value, format) => {
    content = value;
    type = format;
  }}
  onSourceChange={(value) => (content = value)}
  song={parsed.song}
  error={parsed.error}
  {previewTitle}
  {dirty}
  allowLeave={() => saved}
  canEdit
  onSave={save}
  {closeHref}
  {onClose}
>
  {#snippet heading()}
    <label class="min-w-0 flex-1">
      <span class="sr-only">{m.listTitle()}</span>
      <input
        type="text"
        bind:value={title}
        placeholder={metadata(parsed.song).title ?? m.newInlineSongTitle()}
        aria-label={m.listTitle()}
        class="min-h-10 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-2 text-sm shadow-sm focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 sm:px-3"
      />
    </label>
  {/snippet}
</SongSourceEditor>
