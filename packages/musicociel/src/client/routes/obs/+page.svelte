<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { appLinkParams } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";
  import { createProjectorSession } from "#lib/projector-session.svelte";
  import { parseObsOptions } from "#lib/projector-options";
  import ObsSlide from "#lib/ui/ObsSlide.svelte";

  const params = $derived(appLinkParams(page.url.hash));
  const room = $derived(params.get("room") ?? "");
  const options = $derived(parseObsOptions(params.toString()));
  const session = createProjectorSession();

  onMount(session.mount);

  $effect(() => session.setRoom(room));

  $effect(() => {
    const roots = [
      document.documentElement,
      document.body,
      document.getElementById("svelte"),
    ];
    const previous = roots.map((root) =>
      root?.style.getPropertyValue("background-color"),
    );
    for (const root of roots)
      root?.style.setProperty("background-color", "transparent", "important");
    return () => {
      roots.forEach((root, index) => {
        const value = previous[index];
        if (value) root?.style.setProperty("background-color", value);
        else root?.style.removeProperty("background-color");
      });
    };
  });
</script>

<svelte:head>
  <title>{m.obs()} · {m.appName()}</title>
</svelte:head>

<ObsSlide
  song={session.currentSong}
  maxLines={session.maxLines}
  section={session.visibleSection}
  {options}
  connected={session.state.connected}
/>

<style>
  :global(html),
  :global(body),
  :global(#svelte) {
    width: 100%;
    height: 100%;
    margin: 0;
    background: transparent !important;
  }
</style>
