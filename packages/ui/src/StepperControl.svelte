<script lang="ts">
  import type { Snippet } from "svelte";
  import { Minus, Plus, RotateCcw } from "@lucide/svelte";
  import IconButton from "./IconButton.svelte";

  interface Props {
    label: string;
    value: number;
    min: number;
    max: number;
    prefix?: string;
    resetVisible: boolean;
    resetLabel: string;
    disabled?: boolean;
    wrap?: boolean;
    children: Snippet;
    onChange: (value: number) => void;
    onReset?: () => void;
  }

  let {
    label,
    value,
    min,
    max,
    prefix,
    resetVisible,
    resetLabel,
    disabled = false,
    wrap = false,
    children,
    onChange,
    onReset,
  }: Props = $props();

  function adjust(direction: -1 | 1) {
    let next = value + direction;
    if (wrap && next > max) next = min;
    else if (wrap && next < min) next = max;
    else next = Math.max(min, Math.min(max, next));
    onChange(next);
  }
</script>

<div
  role="group"
  aria-label={label}
  class="inline-flex h-9 min-w-0 shrink-0 items-center gap-0.5 rounded-lg border border-neutral-200 bg-white p-0.5 dark:border-neutral-700 dark:bg-neutral-900"
>
  {#if prefix}
    <span
      aria-hidden="true"
      class="shrink-0 px-1 text-[11px] text-neutral-500 dark:text-neutral-400"
    >
      {prefix}
    </span>
  {/if}
  <IconButton
    icon={Minus}
    label={`${label} −1`}
    disabled={disabled || (!wrap && value <= min)}
    class="!h-8 !min-h-8 !w-8 !min-w-8 shrink-0 rounded-md"
    onclick={() => adjust(-1)}
  />
  {@render children()}
  <IconButton
    icon={Plus}
    label={`${label} +1`}
    disabled={disabled || (!wrap && value >= max)}
    class="!h-8 !min-h-8 !w-8 !min-w-8 shrink-0 rounded-md"
    onclick={() => adjust(1)}
  />
  <span class="inline-flex h-8 w-8 shrink-0 items-center justify-center">
    {#if resetVisible}
      <IconButton
        icon={RotateCcw}
        {disabled}
        label={resetLabel}
        title={resetLabel}
        class="!h-8 !min-h-8 !w-8 !min-w-8 shrink-0 rounded-md"
        onclick={() => onReset?.()}
      />
    {/if}
  </span>
</div>
