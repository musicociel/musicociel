<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";

  interface Props {
    loading?: boolean;
    status?: string;
    error?: string;
  }

  let { loading = false, status = "", error = "" }: Props = $props();
</script>

{#if loading || status || error}
  <div
    class="pointer-events-none absolute right-2 top-2 z-20 max-w-[calc(100%-1rem)] rounded-md bg-white/90 px-2 py-1 text-xs text-neutral-600 shadow-sm dark:bg-neutral-900/90 dark:text-neutral-300"
  >
    {#if error}
      <p role="alert">{error}</p>
    {:else if status}
      <p role="status">{status}</p>
    {:else}
      <p role="status">{m.loading()}</p>
    {/if}
  </div>
{/if}
