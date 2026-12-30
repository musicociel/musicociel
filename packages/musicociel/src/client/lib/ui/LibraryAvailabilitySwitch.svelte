<script lang="ts">
  import Switch from "@musicociel/ui/Switch.svelte";
  import {
    isLibraryEnabled,
    setLibraryEnabled,
  } from "#lib/library-availability.svelte";
  import * as m from "#lib/paraglide/messages.js";

  interface Props {
    id: string;
    name: string;
  }

  let { id, name }: Props = $props();
  const enabled = $derived(isLibraryEnabled(id));
</script>

<div class="flex shrink-0 items-center gap-1.5">
  <Switch
    checked={enabled}
    ariaLabel={m.useLibraryNamedOnThisDevice({ name })}
    onChange={(value) => setLibraryEnabled(id, value)}
  />
  <span class="hidden text-xs text-neutral-500 sm:inline dark:text-neutral-400">
    {m.useLibraryOnThisDevice()}
  </span>
</div>
