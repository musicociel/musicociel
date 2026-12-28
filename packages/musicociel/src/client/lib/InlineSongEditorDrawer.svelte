<script lang="ts">
  import type {
    InlineLeadsheet,
    InlineLeadsheetType,
  } from "@musicociel/format";
  import * as m from "#lib/paraglide/messages.js";
  import Badge from "#lib/ui/Badge.svelte";
  import Button from "#lib/ui/Button.svelte";
  import Drawer from "#lib/ui/Drawer.svelte";

  interface Props {
    open: boolean;
    initialTitle?: string;
    initialLeadsheet?: InlineLeadsheet;
    onClose: () => void;
    onSave: (values: {
      title: string | undefined;
      leadsheet: InlineLeadsheet;
    }) => void | Promise<void>;
  }

  let { open, initialTitle, initialLeadsheet, onClose, onSave }: Props =
    $props();

  let titleDraft = $state("");
  let typeDraft = $state<InlineLeadsheetType>("chordpro");
  let contentDraft = $state("");

  $effect(() => {
    if (!open) return;
    titleDraft = initialTitle ?? "";
    typeDraft = initialLeadsheet?.type ?? "chordpro";
    contentDraft = initialLeadsheet?.content ?? "";
  });

  function submit() {
    const trimmedTitle = titleDraft.trim();
    void onSave({
      title: trimmedTitle || undefined,
      leadsheet: {
        type: typeDraft,
        content: contentDraft,
      },
    });
  }
</script>

<Drawer {open} title={m.editInlineSong()} {onClose}>
  <div class="grid gap-4">
    <div class="flex items-center gap-2">
      <Badge variant="brand">{m.inlineSong()}</Badge>
    </div>

    <label class="grid gap-1">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.listTitle()}
      </span>
      <input
        type="text"
        bind:value={titleDraft}
        placeholder={m.newInlineSongTitle()}
        class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 focus:border-brand-600 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus:border-brand-400"
      />
    </label>

    <label class="grid gap-1">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.inlineSongFormat()}
      </span>
      <select
        bind:value={typeDraft}
        class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
      >
        <option value="chordpro">{m.formatChordPro()}</option>
        <option value="opensong">{m.formatOpenSong()}</option>
      </select>
    </label>

    <label class="grid gap-1">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.inlineSongContent()}
      </span>
      <textarea
        bind:value={contentDraft}
        rows={14}
        spellcheck="false"
        class="min-h-[16rem] w-full resize-y rounded-lg border border-neutral-200 bg-white p-3 font-mono text-sm leading-relaxed text-neutral-900 focus:border-brand-600 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus:border-brand-400"
      ></textarea>
    </label>

    <div class="flex justify-end gap-2">
      <Button variant="secondary" onclick={onClose}>
        {m.cancel()}
      </Button>
      <Button variant="primary" onclick={submit}>
        {m.save()}
      </Button>
    </div>
  </div>
</Drawer>
