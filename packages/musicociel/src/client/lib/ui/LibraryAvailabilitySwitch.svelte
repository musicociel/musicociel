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

<Switch
  checked={enabled}
  ariaLabel={m.includeLibraryInSearchResults({ name })}
  onChange={(value) => setLibraryEnabled(id, value)}
/>
