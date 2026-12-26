<script lang="ts">
  import type { Component, Snippet } from "svelte";

  interface Props {
    variant?: "primary" | "secondary" | "ghost" | "danger";
    size?: "sm" | "md";
    icon?: Component;
    type?: "button" | "submit";
    disabled?: boolean;
    onclick?: (event: MouseEvent) => void;
    ariaLabel?: string;
    ariaPressed?: boolean;
    title?: string;
    class?: string;
    children: Snippet;
  }

  let {
    variant = "primary",
    size = "md",
    icon,
    type = "button",
    disabled = false,
    onclick,
    ariaLabel,
    ariaPressed,
    title,
    class: className = "",
    children,
  }: Props = $props();
  let Icon = $derived(icon);

  const variants = {
    primary:
      "border border-brand-700 bg-brand-700 text-white shadow-sm hover:bg-brand-800 hover:border-brand-800",
    secondary:
      "border border-neutral-200 bg-white text-neutral-800 shadow-sm hover:border-brand-300 hover:bg-brand-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800",
    ghost:
      "border border-transparent bg-transparent text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800",
    danger:
      "border border-rose-700 bg-rose-700 text-white shadow-sm hover:border-rose-800 hover:bg-rose-800",
  };
  const sizes = {
    sm: "min-h-10 px-3 text-sm",
    md: "min-h-11 px-4 text-sm font-semibold",
  };
</script>

<button
  {type}
  {disabled}
  {onclick}
  aria-label={ariaLabel}
  aria-pressed={ariaPressed}
  {title}
  class={`inline-flex min-w-10 items-center justify-center gap-2 rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:opacity-50 ${variants[variant]} ${sizes[size]} ${className}`}
>
  {#if Icon}
    <Icon size={18} strokeWidth={2} aria-hidden="true" />
  {/if}
  {@render children()}
</button>
