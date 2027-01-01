<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Modal from "@musicociel/ui/Modal.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import * as m from "#lib/paraglide/messages.js";

  interface Props {
    name: string;
    busy?: boolean;
    error?: string;
    pattern?: string;
    onSubmit: (event: Event) => void;
    onClose: () => void;
  }

  let {
    name = $bindable(),
    busy = false,
    error = "",
    pattern,
    onSubmit,
    onClose,
  }: Props = $props();
</script>

<Modal title={m.renameLibrary()} {onClose}>
  <form class="grid gap-4" onsubmit={onSubmit}>
    <label class="grid gap-1 text-sm">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {m.libraryName()}
      </span>
      <input
        bind:value={name}
        name="name"
        required
        maxlength="80"
        {pattern}
        title={pattern ? m.invalidLibraryName() : undefined}
        autocomplete="off"
        data-autofocus
        class={`${inputClass} w-full`}
      />
    </label>
    {#if error}
      <Alert variant="error">{error}</Alert>
    {/if}
    <div class="flex justify-end gap-2">
      <Button variant="secondary" disabled={busy} onclick={onClose}>
        {m.cancel()}
      </Button>
      <Button type="submit" disabled={busy}>
        {m.rename()}
      </Button>
    </div>
  </form>
</Modal>
