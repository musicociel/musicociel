<script lang="ts">
  import type { Component, Snippet } from "svelte";
  import { buttonClass } from "./button-classes.js";

  interface Props {
    href: string;
    variant?: "primary" | "secondary" | "ghost" | "danger";
    size?: "sm" | "md";
    icon?: Component;
    target?: string;
    rel?: string;
    onclick?: (event: MouseEvent) => void;
    ariaLabel?: string;
    title?: string;
    class?: string;
    children: Snippet;
  }

  let {
    href,
    variant = "primary",
    size = "md",
    icon,
    target,
    rel,
    onclick,
    ariaLabel,
    title,
    class: className = "",
    children,
  }: Props = $props();
  let Icon = $derived(icon);
</script>

<a
  {href}
  {target}
  {rel}
  {onclick}
  aria-label={ariaLabel}
  {title}
  class={buttonClass(variant, size, className)}
>
  {#if Icon}
    <Icon size={18} strokeWidth={2} aria-hidden="true" />
  {/if}
  {@render children()}
</a>
