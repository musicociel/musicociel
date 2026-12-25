<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { metadata } from "@musicociel/chordpro";
  import * as m from "#lib/paraglide/messages.js";
  import SongText from "#lib/SongText.svelte";
  import ProjectorExitControl from "#lib/ui/ProjectorExitControl.svelte";
  import ProjectorSettingsPanel from "#lib/ui/ProjectorSettingsPanel.svelte";
  import { createProjectorSession } from "#lib/projector-session.svelte";
  import {
    DEFAULT_PROJECTOR_SETTINGS,
    type ProjectorSettings,
  } from "#lib/projector-options";

  const room = $derived(page.url.searchParams.get("room") ?? "");
  const session = createProjectorSession();
  let settings = $state<ProjectorSettings>(DEFAULT_PROJECTOR_SETTINGS);
  let settingsOpen = $state(false);
  let backgroundUrl = $state("");
  const songMetadata = $derived(
    session.currentSong ? metadata(session.currentSong) : undefined,
  );
  const songTitle = $derived(
    [songMetadata?.title, songMetadata?.artist].filter(Boolean).join(" · "),
  );
  const isFirstSlide = $derived(session.visibleSection === 0);
  const showTitle = $derived(
    settings.title === "header" || (settings.title === "start" && isFirstSlide),
  );

  onMount(session.mount);

  $effect(() => {
    session.setRoom(room);
  });
</script>

<svelte:head>
  <title>{m.projector()} · {m.appName()}</title>
</svelte:head>

<div class="projector-screen" data-connected={session.state.connected}>
  {#if backgroundUrl}
    <div
      class="projector-backdrop"
      aria-hidden="true"
      style={`background-image: url("${backgroundUrl}")`}
    ></div>
    <div
      class="projector-dim"
      aria-hidden="true"
      style:opacity={settings.dim}
    ></div>
  {/if}
  {#if session.state.accessRevoked}
    <div
      class="grid h-full place-items-center px-6 text-center text-white"
      role="status"
    >
      <div class="grid gap-3">
        <h1 class="text-xl font-semibold">{m.sessionAccessDenied()}</h1>
        <a class="font-semibold underline" href="/">{m.goHome()}</a>
      </div>
    </div>
  {:else if session.state.sessionEnded}
    <div
      class="grid h-full place-items-center px-6 text-center text-white"
      role="status"
    >
      <div class="grid gap-3">
        <h1 class="text-xl font-semibold">{m.sessionEnded()}</h1>
        <a class="font-semibold underline" href="/">{m.goHome()}</a>
      </div>
    </div>
  {:else}
    <ProjectorExitControl onSettings={() => (settingsOpen = !settingsOpen)} />
    <ProjectorSettingsPanel
      open={settingsOpen}
      onClose={() => (settingsOpen = false)}
      onBackgroundChange={(url) => (backgroundUrl = url)}
      onSettingsChange={(next) => (settings = next)}
    />
    {#if !session.state.connected}
      <span
        class="fixed right-3 top-3 z-10 h-2 w-2 rounded-full bg-red-500"
        role="status"
        aria-label={m.disconnected()}
      ></span>
    {/if}
    {#if showTitle && songTitle}
      <p class="projector-title" data-title-mode={settings.title}>
        {songTitle}
      </p>
    {/if}
    {#if session.liveEntry && session.currentSong}
      <div class="projector-content">
        <SongText
          song={session.currentSong}
          maxLines={session.maxLines}
          onlySection={session.visibleSection}
          showChords={false}
          fontSize={72}
          autoFit
          showCommentSections
        />
      </div>
    {/if}
  {/if}
</div>
