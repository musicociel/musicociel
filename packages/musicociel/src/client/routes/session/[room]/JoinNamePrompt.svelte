<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import Button from "@musicociel/ui/Button.svelte";
  import { dismissDialogOnEscape } from "@musicociel/ui/dialog-escape.js";

  interface Props {
    name: string;
    onDone: (save: boolean) => void;
  }

  let { name = $bindable(), onDone }: Props = $props();
</script>

<div
  class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
>
  <div
    class="grid w-full max-w-md gap-4 rounded-t-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl"
    role="dialog"
    aria-modal="true"
    aria-label={m.deviceName()}
    {@attach dismissDialogOnEscape(() => onDone(false))}
  >
    <div>
      <h2 class="text-base font-semibold">{m.deviceName()}</h2>
      <p class="mt-1 text-sm text-neutral-600 dark:text-neutral-300">
        {m.firstJoinPrompt()}
      </p>
    </div>
    <label class="grid gap-1 text-sm">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.deviceName()}
      </span>
      <input
        bind:value={name}
        maxlength="60"
        autocomplete="nickname"
        class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
    <div class="flex justify-end gap-2">
      <Button variant="secondary" onclick={() => onDone(false)}>
        {m.skip()}
      </Button>
      <Button onclick={() => onDone(true)}>
        {m.saveName()}
      </Button>
    </div>
  </div>
</div>
