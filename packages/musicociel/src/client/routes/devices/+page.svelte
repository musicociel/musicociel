<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import AccessManager from "#lib/ui/AccessManager.svelte";
</script>

<svelte:head>
  <title>{m.access()} · {m.appName()}</title>
</svelte:head>

<AccessManager />
