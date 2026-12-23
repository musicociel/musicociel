<script lang="ts">
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { parse } from "@musicociel/chordpro";
  import type { ChordProSong } from "@musicociel/chordpro";
  import * as m from "#lib/paraglide/messages.js";
  import SongText from "#lib/SongText.svelte";
  import ProjectorExitControl from "#lib/ui/ProjectorExitControl.svelte";

  let song = $state<ChordProSong>();
  let section = $state(0);
  let connected = $state(false);
  let sourceKey = $state<string | undefined>();
  let targetKey = $state<string | undefined>();
  let capo = $state(0);
  let transpose = $state(0);
  let channel: BroadcastChannel | undefined;
  const room = $derived(page.url.searchParams.get("room") ?? "");

  onMount(() => {
    if (typeof BroadcastChannel === "undefined" || !room) return;
    channel = new BroadcastChannel(`musicociel-projector-${room}`);
    channel.onmessage = (event) => {
      const value = event.data as {
        type?: string;
        text?: string;
        section?: number;
        sourceKey?: string;
        targetKey?: string;
        capo?: number;
        transpose?: number;
      };
      if (value.type === "closed") {
        connected = false;
        song = undefined;
        section = 0;
        sourceKey = undefined;
        targetKey = undefined;
        return;
      }
      connected = true;
      section = Number.isInteger(value.section) ? Number(value.section) : 0;
      sourceKey = value.sourceKey;
      targetKey = value.targetKey;
      capo = value.capo ?? 0;
      transpose = value.transpose ?? 0;
      song = value.text ? parse(value.text) : undefined;
    };
    channel.postMessage({ type: "ready" });
    return () => channel?.close();
  });
</script>

<svelte:head>
  <title>
    {m.projector()} ·
    {m.appName()}
  </title>
</svelte:head>

<div class="projector-screen">
  <ProjectorExitControl />
  <span
    class={`fixed right-3 top-3 z-10 h-2 w-2 rounded-full ${
      connected ? "bg-emerald-500" : "bg-red-500"
    }`}
    role="status"
    aria-label={connected ? m.connected() : m.disconnected()}
  ></span>
  {#if !connected}
    <p
      class="grid h-full w-full place-items-center px-6 text-center text-xl text-neutral-400"
      role="status"
    >
      {m.projectorDisconnected()}
    </p>
  {:else if song}
    <SongText
      {song}
      onlySection={section}
      showChords={false}
      {sourceKey}
      {targetKey}
      {capo}
      semitones={transpose}
      fontSize={72}
      autoFit
      showCommentSections
    />
  {/if}
</div>
