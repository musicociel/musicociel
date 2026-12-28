<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import InlineSongEditorRoute from "../../../../../../InlineSongEditorRoute.svelte";

  const parentHref = $derived(
    resolve("/lib/[library]/setlist/[...path]", {
      library: page.params.library ?? "",
      path: page.params.path ?? "",
    }),
  );
</script>

<InlineSongEditorRoute
  parentRouteId="/lib/[library]/setlist/[...path]"
  {parentHref}
/>
