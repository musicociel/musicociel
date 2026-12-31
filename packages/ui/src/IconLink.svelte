<script lang="ts">
  import type { Component } from "svelte";

  interface Props {
    icon: Component;
    label: string;
    href: string;
    title?: string;
    onclick?: (event: MouseEvent) => void;
    class?: string;
  }

  let {
    icon,
    label,
    href,
    title,
    onclick,
    class: className = "",
  }: Props = $props();
  let Icon = $derived(icon);
</script>

<a
  {href}
  aria-label={label}
  title={title ?? label}
  {onclick}
  class={`inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-transparent text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-white ${className}`}
>
  <Icon size={20} strokeWidth={1.9} aria-hidden="true" />
</a>
