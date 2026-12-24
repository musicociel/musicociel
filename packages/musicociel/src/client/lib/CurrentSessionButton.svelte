<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { Radio } from "@lucide/svelte";
  import {
    currentSessionStore,
    validateCurrentSession,
    type CurrentSessionRecord,
  } from "./current-session.js";
  import * as m from "./paraglide/messages.js";
  import IconButton from "./ui/IconButton.svelte";

  let current = $state<CurrentSessionRecord | null>(null);
  const sessionPath = $derived(
    current ? `/session/${encodeURIComponent(current.room)}` : "",
  );
  const onSessionPage = $derived(
    current !== null && page.url.pathname === sessionPath,
  );

  onMount(() => {
    let validatedRoom = "";
    const unsubscribe = currentSessionStore.subscribe((value) => {
      current = value;
      if (!value) validatedRoom = "";
      else if (value.room !== validatedRoom) {
        validatedRoom = value.room;
        void validateCurrentSession();
      }
    });
    const validateWhenOnline = () => void validateCurrentSession();
    window.addEventListener("online", validateWhenOnline);
    return () => {
      unsubscribe();
      window.removeEventListener("online", validateWhenOnline);
    };
  });

  function returnToSession() {
    if (current) void goto(sessionPath);
  }
</script>

{#if current && !onSessionPage}
  <IconButton
    icon={Radio}
    label={m.backToSession({ name: current.name })}
    title={m.backToSession({ name: current.name })}
    class="h-8 min-h-8 w-8 min-w-8"
    onclick={returnToSession}
  />
{/if}
