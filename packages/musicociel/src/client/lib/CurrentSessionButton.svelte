<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { Link, Radio, Unlink } from "@lucide/svelte";
  import {
    currentSessionStore,
    validateCurrentSession,
    type CurrentSessionRecord,
  } from "./current-session.js";
  import * as m from "./paraglide/messages.js";
  import IconButton from "./ui/IconButton.svelte";

  interface Props {
    sessionPage?: boolean;
    following?: boolean;
    ended?: boolean;
    onSync?: () => void;
  }

  let {
    sessionPage = false,
    following = false,
    ended = false,
    onSync,
  }: Props = $props();
  let current = $state<CurrentSessionRecord | null>(null);
  const onSessionPage = $derived(
    current !== null &&
      page.route.id === "/session/[room]" &&
      page.params.room === current.room,
  );
  const label = $derived(
    sessionPage
      ? following
        ? m.following()
        : m.notFollowingTapToFollow()
      : current
        ? m.backToSession({ name: current.name })
        : m.appName(),
  );
  const icon = $derived(sessionPage ? (following ? Link : Unlink) : Radio);
  const buttonClass = $derived(
    sessionPage && following
      ? "h-9 min-h-9 w-9 min-w-9 text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-950 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
      : "h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10",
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
    if (sessionPage) {
      onSync?.();
      return;
    }
    if (current)
      void goto(resolve("/session/[room]#follow=1", { room: current.room }));
  }
</script>

{#if current && (sessionPage || !onSessionPage)}
  <IconButton
    {icon}
    {label}
    title={label}
    class={buttonClass}
    pressed={sessionPage ? following : undefined}
    disabled={sessionPage && ended}
    onclick={returnToSession}
  />
{/if}
