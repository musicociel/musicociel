<script lang="ts">
  import type { Component, Snippet } from "svelte";
  import { buttonClass } from "./button-classes.js";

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
</script>

<button
  {type}
  {disabled}
  {onclick}
  aria-label={ariaLabel}
  aria-pressed={ariaPressed}
  {title}
  class={buttonClass(variant, size, className)}
>
  {#if Icon}
    <Icon size={18} strokeWidth={2} aria-hidden="true" />
  {/if}
  {@render children()}
</button>
