<script lang="ts">
  import { TriangleAlert } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { experimentalBuild } from "#lib/build-info";
</script>

{#if experimentalBuild}
  <div
    class="border-b border-amber-300 bg-amber-100 px-3 py-1 text-center text-xs font-medium leading-5 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
    role="note"
  >
    <TriangleAlert
      size={14}
      class="mr-1 inline-block align-middle"
      aria-hidden="true"
    />
    <span>{m.experimentalVersionNotice()}</span>
  </div>
{/if}
