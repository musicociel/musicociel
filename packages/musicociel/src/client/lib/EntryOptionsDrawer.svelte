<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import { capoFromInput } from "#lib/capo";
  import {
    keyTransposeOptions,
    keyTransposition,
    notationForChordNameStyle,
    type ChordNameStyle,
  } from "#lib/song-layout";
  import CapoControl from "#lib/CapoControl.svelte";
  import KeyTransposeControl from "#lib/KeyTransposeControl.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Drawer from "@musicociel/ui/Drawer.svelte";

  interface Props {
    open: boolean;
    entryTitle?: string;
    sourceKey?: string;
    sourceCapo?: string | number;
    initialKey?: string;
    initialCapo?: number;
    initialComment?: string;
    chordNames: ChordNameStyle;
    onClose: () => void;
    onSave: (values: {
      key: string | undefined;
      capo: number | undefined;
      comment: string | undefined;
    }) => void | Promise<void>;
  }

  let {
    open,
    entryTitle,
    sourceKey,
    sourceCapo,
    initialKey,
    initialCapo,
    initialComment,
    chordNames,
    onClose,
    onSave,
  }: Props = $props();

  let keyDraft = $state("");
  let capoDraft = $state<number | undefined>(undefined);
  let commentDraft = $state("");

  $effect(() => {
    if (!open) return;
    keyDraft = initialKey ?? "";
    capoDraft = initialCapo;
    commentDraft = initialComment ?? "";
  });

  const planDefaultCapo = $derived(capoFromInput(String(sourceCapo ?? 0)) ?? 0);
  const planKeyOptions = $derived(
    sourceKey
      ? keyTransposeOptions(sourceKey, notationForChordNameStyle(chordNames))
      : [],
  );
  const planKeyValue = $derived.by(() => {
    if (!sourceKey || !keyDraft.trim()) return 0;
    const transposition = keyTransposition(sourceKey, keyDraft.trim());
    return transposition > 6 ? transposition - 12 : transposition;
  });

  function changePlanKey(value: number) {
    if (value === 0) {
      keyDraft = "";
      return;
    }
    const option = planKeyOptions.find((item) => item.value === value);
    keyDraft = option?.key ?? "";
  }

  function submit() {
    const trimmedKey = keyDraft.trim();
    const trimmedComment = commentDraft.trim();
    void onSave({
      key: trimmedKey || undefined,
      capo: capoDraft,
      comment: trimmedComment || undefined,
    });
  }
</script>

<Drawer
  closeLabel={m.close()}
  {open}
  title={entryTitle ? `${m.entryOptions()} — ${entryTitle}` : m.entryOptions()}
  {onClose}
>
  <div class="grid gap-4">
    <div class="grid gap-1 text-sm">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.key()}
      </span>
      <KeyTransposeControl
        label={m.key()}
        resetLabel={m.resetSongKey()}
        {sourceKey}
        value={planKeyValue}
        defaultValue={0}
        display={notationForChordNameStyle(chordNames)}
        disabled={planKeyOptions.length === 0}
        onChange={changePlanKey}
        onReset={() => (keyDraft = "")}
      />
      {#if planKeyOptions.length === 0}
        <span class="text-xs text-neutral-500 dark:text-neutral-400">
          {m.keySourceUnavailable()}
        </span>
      {/if}
    </div>

    <div class="grid gap-1">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.capo()}
      </span>
      <CapoControl
        label={m.capo()}
        resetLabel={m.resetSongCapo()}
        value={capoDraft}
        defaultValue={planDefaultCapo}
        onChange={(value) =>
          (capoDraft = value === planDefaultCapo ? undefined : value)}
        onReset={() => (capoDraft = undefined)}
      />
    </div>

    <label class="grid gap-1">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.comment()}
      </span>
      <input
        type="text"
        bind:value={commentDraft}
        placeholder={m.comment()}
        class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 text-sm text-neutral-900 focus:border-brand-600 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus:border-brand-400"
      />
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
