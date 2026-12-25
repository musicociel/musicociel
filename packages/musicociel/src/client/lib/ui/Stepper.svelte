<script lang="ts">
  import type { Component } from "svelte";
  import { Minus, Plus } from "@lucide/svelte";
  import IconButton from "./IconButton.svelte";

  interface Props {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    integer?: boolean;
    compact?: boolean;
    format?: (value: number) => string;
    prefixIcon?: Component;
    prefixLabel?: string;
    onChange: (value: number) => void;
  }

  let {
    label,
    value,
    min,
    max,
    step = 1,
    integer = false,
    compact = false,
    format = String,
    prefixIcon,
    prefixLabel,
    onChange,
  }: Props = $props();
  let PrefixIcon = $derived(prefixIcon);

  function adjust(amount: number) {
    const next = Math.max(min, Math.min(max, value + amount * step));
    onChange(integer ? Math.round(next) : next);
  }
</script>

<div
  class={`inline-flex min-h-10 items-center rounded-lg border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900 ${
    compact ? "gap-0 p-0 sm:gap-1 sm:p-0.5" : "gap-1 p-0.5"
  }`}
>
  {#if PrefixIcon}
    <span
      class="inline-flex h-8 w-5 shrink-0 items-center justify-center text-neutral-500 dark:text-neutral-400"
      aria-label={prefixLabel ?? label}
      title={prefixLabel ?? label}
    >
      <PrefixIcon size={16} strokeWidth={1.9} aria-hidden="true" />
    </span>
  {/if}
  <IconButton
    icon={Minus}
    label={`${label} −${step}`}
    disabled={value <= min}
    class={compact ? "!h-8 !min-h-8 !w-8 !min-w-8 rounded-md" : ""}
    onclick={() => adjust(-1)}
  />
  <output
    class={`text-center font-semibold tabular-nums text-neutral-800 dark:text-neutral-100 ${
      compact
        ? "min-w-6 px-0 text-xs sm:min-w-8 sm:px-1 sm:text-sm"
        : "min-w-8 px-1 text-sm"
    }`}
    aria-live="polite"
  >
    {format(value)}
  </output>
  <IconButton
    icon={Plus}
    label={`${label} +${step}`}
    disabled={value >= max}
    class={compact ? "!h-8 !min-h-8 !w-8 !min-w-8 rounded-md" : ""}
    onclick={() => adjust(1)}
  />
</div>
