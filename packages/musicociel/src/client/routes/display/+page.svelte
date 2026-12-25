<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { metadata } from "@musicociel/chordpro";
  import * as m from "#lib/paraglide/messages.js";
  import { ensureDevice, renameDevice } from "#lib/api";
  import SongText from "#lib/SongText.svelte";
  import ObsSlide from "#lib/ui/ObsSlide.svelte";
  import { createProjectorSession } from "#lib/projector-session.svelte";
  import ProjectorExitControl from "#lib/ui/ProjectorExitControl.svelte";
  import ProjectorSettingsPanel from "#lib/ui/ProjectorSettingsPanel.svelte";
  import {
    DEFAULT_PROJECTOR_SETTINGS,
    parseObsOptions,
    type ProjectorSettings,
  } from "#lib/projector-options";

  interface DisplayStatus {
    display: boolean;
    name: string;
    mode?: "projector" | "obs";
    room?: string;
  }

  const session = createProjectorSession();
  const obsOptions = $derived(
    parseObsOptions(page.url.searchParams.toString()),
  );
  let status = $state<DisplayStatus>({ display: false, name: "" });
  let nameDraft = $state("");
  let error = $state("");
  let settings = $state<ProjectorSettings>(DEFAULT_PROJECTOR_SETTINGS);
  let settingsOpen = $state(false);
  let backgroundUrl = $state("");
  let savingName = $state(false);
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
  const isObsDisplay = $derived(
    status.display && status.mode === "obs" && Boolean(status.room),
  );

  $effect(() => {
    const enabled = isObsDisplay;
    const roots = [
      document.documentElement,
      document.body,
      document.getElementById("svelte"),
    ];
    for (const root of roots)
      root?.classList.toggle("display-obs-transparent", enabled);
    return () => {
      if (enabled)
        for (const root of roots)
          root?.classList.remove("display-obs-transparent");
    };
  });

  async function refresh() {
    try {
      const response = await fetch("/api/displays/me", { cache: "no-store" });
      if (!response.ok) throw new Error();
      status = (await response.json()) as DisplayStatus;
      status.mode ??= "projector";
      if (nameDraft === "" || nameDraft === status.name)
        nameDraft = status.name;
      session.setRoom(status.display ? (status.room ?? "") : "");
      error = "";
    } catch {
      error = m.displaysLoadFailed();
    }
  }

  async function changeMode(mode: "projector" | "obs") {
    try {
      const response = await fetch("/api/displays/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (!response.ok) throw new Error();
      status = { ...status, mode };
    } catch {
      error = m.displayModeSaveFailed();
    }
  }

  async function saveName() {
    savingName = true;
    error = "";
    try {
      const device = await renameDevice(nameDraft.trim() || "Guest");
      nameDraft = device.name;
      status = { ...status, name: device.name };
    } catch {
      error = m.displayNameSaveFailed();
    } finally {
      savingName = false;
    }
  }

  onMount(() => {
    void (async () => {
      await ensureDevice();
      await refresh();
      const requestedMode = new URLSearchParams(location.search).get("mode");
      if (
        status.display &&
        (requestedMode === "obs" || requestedMode === "projector") &&
        requestedMode !== status.mode
      )
        await changeMode(requestedMode);
    })();
    const timer = window.setInterval(() => void refresh(), 3000);
    const online = () => void refresh();
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visible);
    };
  });
</script>

<svelte:head>
  <title>{m.displays()} · {m.appName()}</title>
</svelte:head>

<div
  class={`projector-screen ${isObsDisplay ? "display-obs" : ""}`}
  data-connected={session.state.connected}
>
  {#if status.display && status.mode !== "obs"}
    <ProjectorExitControl onSettings={() => (settingsOpen = !settingsOpen)} />
    <ProjectorSettingsPanel
      open={settingsOpen}
      onClose={() => (settingsOpen = false)}
      onBackgroundChange={(url) => (backgroundUrl = url)}
      onSettingsChange={(next) => (settings = next)}
    />
  {/if}
  {#if status.display && status.room && session.liveEntry && session.currentSong}
    {#if status.mode === "obs"}
      <ObsSlide
        song={session.currentSong}
        maxLines={session.maxLines}
        section={session.visibleSection}
        options={obsOptions}
        connected={session.state.connected}
      />
    {:else}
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
      {#if showTitle && songTitle}
        <p class="projector-title" data-title-mode={settings.title}>
          {songTitle}
        </p>
      {/if}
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
  {:else}
    <main class="grid w-full max-w-lg gap-5 px-6 text-center">
      {#if !status.display}
        <h1 class="text-2xl font-semibold">{m.displayNeedsAccess()}</h1>
        <p>{m.displayAskAdmin()}</p>
      {:else}
        <h1 class="text-2xl font-semibold">{m.displayWaiting()}</h1>
        <p class="text-white/70">{status.name}</p>
        <label class="grid gap-1 text-left text-sm">
          <span>{m.displayMode()}</span>
          <select
            value={status.mode ?? "projector"}
            onchange={(event) =>
              void changeMode(event.currentTarget.value as "projector" | "obs")}
            class="rounded-md border border-neutral-600 bg-neutral-900 px-3 py-2 text-neutral-100"
          >
            <option value="projector">{m.projector()}</option>
            <option value="obs">{m.obs()}</option>
          </select>
        </label>
        <form
          class="grid gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            void saveName();
          }}
        >
          <label for="display-name" class="text-sm">{m.deviceName()}</label>
          <input
            id="display-name"
            bind:value={nameDraft}
            class="rounded-md border border-neutral-600 bg-neutral-900 px-3 py-2 text-neutral-100"
          />
          <button
            type="submit"
            disabled={savingName}
            class="rounded-md bg-white/15 px-3 py-2"
          >
            {m.save()}
          </button>
        </form>
      {/if}
      {#if error}<p role="alert">{error}</p>{/if}
    </main>
  {/if}
</div>

<style>
  .display-obs {
    background: transparent;
  }

  :global(html.display-obs-transparent),
  :global(body.display-obs-transparent),
  :global(#svelte.display-obs-transparent) {
    background: transparent !important;
  }
</style>
