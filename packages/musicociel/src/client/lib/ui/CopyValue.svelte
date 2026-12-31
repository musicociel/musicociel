<script lang="ts">
  import Button from "@musicociel/ui/Button.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { copyText, copyTextAvailable } from "@musicociel/ui/copy-text.js";
  import { Copy } from "@lucide/svelte";

  interface Props {
    value: string;
    label: string;
    copyLabel: string;
  }

  let { value, label, copyLabel }: Props = $props();
  let canCopy = $state(copyTextAvailable());
  let copyFailed = $state(false);

  async function copy() {
    copyFailed = false;
    try {
      await copyText(value);
    } catch {
      canCopy = false;
      copyFailed = true;
    }
  }
</script>

<div class="flex min-w-0 items-center gap-2">
  <input
    class={`${inputClass} min-h-8 min-w-0 flex-1 px-2 py-1 font-mono text-xs`}
    readonly
    {value}
    aria-label={label}
    onclick={(event) => event.currentTarget.select()}
  />
  {#if canCopy}
    <Button
      size="sm"
      variant="secondary"
      icon={Copy}
      ariaLabel={copyLabel}
      title={copyLabel}
      onclick={() => void copy()}
    >
      <span class="sr-only">{copyLabel}</span>
    </Button>
  {/if}
</div>
{#if copyFailed}
  <span class="sr-only" role="alert">{copyLabel}</span>
{/if}
