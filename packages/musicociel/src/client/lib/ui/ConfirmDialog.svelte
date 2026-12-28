<script lang="ts">
  import * as m from "../paraglide/messages.js";
  import Alert from "./Alert.svelte";
  import Button from "./Button.svelte";
  import Modal from "./Modal.svelte";

  interface Props {
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    busy?: boolean;
    error?: string;
    onConfirm: () => void;
    onCancel: () => void;
  }

  let {
    title,
    message,
    confirmLabel,
    danger = true,
    busy = false,
    error = "",
    onConfirm,
    onCancel,
  }: Props = $props();
</script>

<Modal {title} onClose={onCancel}>
  <p class="text-sm break-words text-neutral-700 dark:text-neutral-200">
    {message}
  </p>
  {#if error}
    <Alert>{error}</Alert>
  {/if}
  <div class="flex flex-wrap justify-end gap-2">
    <Button variant="secondary" disabled={busy} onclick={onCancel}>
      {m.cancel()}
    </Button>
    <Button
      variant={danger ? "danger" : "primary"}
      disabled={busy}
      onclick={onConfirm}
    >
      {confirmLabel}
    </Button>
  </div>
</Modal>
