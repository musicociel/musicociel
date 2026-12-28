<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import InlineSongEditorRoute from "../../../../InlineSongEditorRoute.svelte";

  const parentHref = $derived(
    resolve("/session/[room]", { room: page.params.room ?? "" }),
  );
</script>

<InlineSongEditorRoute parentRouteId="/session/[room]" {parentHref} />
