<script lang="ts">
  import type { Component } from "svelte";

  interface Props {
    icon: Component;
    label: string;
    title?: string;
    disabled?: boolean;
    onclick?: (event: MouseEvent) => void;
    class?: string;
    pressed?: boolean;
    expanded?: boolean;
    controls?: string;
  }

  let {
    icon,
    label,
    title,
    disabled = false,
    onclick,
    class: className = "",
    pressed,
    expanded,
    controls,
  }: Props = $props();
  let Icon = $derived(icon);
</script>

<button
  type="button"
  aria-label={label}
  title={title ?? label}
  aria-pressed={pressed}
  aria-expanded={expanded}
  aria-controls={controls}
  {disabled}
  {onclick}
  class={`inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-transparent text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed disabled:opacity-45 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-white ${className}`}
>
  <Icon size={20} strokeWidth={1.9} aria-hidden="true" />
</button>
