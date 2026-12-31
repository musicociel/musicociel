<script lang="ts">
  import type { Snippet } from "svelte";
  import { ChevronLeft } from "@lucide/svelte";

  interface Props {
    backHref: string;
    backLabel: string;
    title: string;
    subtitle?: string;
    actions?: Snippet;
  }

  let { backHref, backLabel, title, subtitle, actions }: Props = $props();
</script>

<div class="flex min-w-0 flex-wrap items-end justify-between gap-3">
  <div class="min-w-0">
    <a
      class="inline-flex min-h-8 items-center gap-1 text-sm font-medium text-neutral-600 hover:text-brand-700 dark:text-neutral-300 dark:hover:text-brand-300"
      href={backHref}
    >
      <ChevronLeft size={16} aria-hidden="true" />
      {backLabel}
    </a>
    <h1 class="mt-1 truncate text-2xl font-bold tracking-tight">{title}</h1>
    {#if subtitle}
      <p class="truncate text-sm text-neutral-500 dark:text-neutral-400">
        {subtitle}
      </p>
    {/if}
  </div>
  {#if actions}
    <div class="flex shrink-0 flex-wrap items-center gap-2">
      {@render actions()}
    </div>
  {/if}
</div>
