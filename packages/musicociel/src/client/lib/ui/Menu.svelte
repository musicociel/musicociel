<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";

  interface Props extends HTMLButtonAttributes {
    label: string;
    trigger: Snippet;
    children: Snippet;
    open?: boolean;
    panelClass?: string;
    panelId?: string;
    panelRole?: "menu";
  }

  let {
    label,
    trigger,
    children,
    open = $bindable(false),
    panelClass = "right-0 min-w-44 gap-1 p-1",
    panelId,
    panelRole,
    class: className = "",
    ...rest
  }: Props = $props();
  let root: HTMLDivElement | undefined = $state();
  let button: HTMLElement | undefined = $state();
  const uid = $props.id();
  const id = $derived(panelId ?? `menu-${uid}`);

  function handlePointerDown(event: Event) {
    if (open && root && !event.composedPath().includes(root)) open = false;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!open || event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    open = false;
    button?.focus();
  }

  function closeAfterAction(event: MouseEvent) {
    if ((event.target as Element).closest("button, a")) open = false;
  }
</script>

<svelte:window
  onpointerdowncapture={handlePointerDown}
  onfocusin={handlePointerDown}
  onkeydowncapture={handleKeydown}
/>

<div bind:this={root} class="relative shrink-0">
  <button
    bind:this={button}
    type="button"
    aria-label={label}
    title={label}
    aria-expanded={open}
    aria-controls={open ? id : undefined}
    class={className}
    onclick={() => (open = !open)}
    {...rest}
  >
    {@render trigger()}
  </button>
  {#if open}
    <div
      {id}
      role={panelRole}
      class={`absolute top-full z-30 mt-1 grid rounded-lg border border-neutral-200 bg-white text-neutral-900 shadow-xl dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 ${panelClass}`}
      onclick={closeAfterAction}
    >
      {@render children()}
    </div>
  {/if}
</div>
