<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import { Link, ListMusic, Radio, Unlink } from "@lucide/svelte";
  import {
    currentListStore,
    hasSetlistDraft,
    setlistDraftUpdatedEvent,
    type CurrentListRecord,
  } from "./current-list.js";
  import { validateCurrentSession } from "./current-session.js";
  import * as m from "./paraglide/messages.js";
  import IconButton from "@musicociel/ui/IconButton.svelte";
  import IconLink from "@musicociel/ui/IconLink.svelte";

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
  let current = $state<CurrentListRecord | null>(null);
  let draftRevision = $state(0);

  const onCurrentPage = $derived(
    current !== null &&
      (current.kind === "session"
        ? page.route.id === "/session/[room]" &&
          page.params.room === current.room
        : page.route.id === "/lib/[library]/setlist/[...path]" &&
          page.params.library === current.library &&
          page.params.path === current.path),
  );

  const hasUnsavedDraft = $derived.by(() => {
    void draftRevision;
    return current?.kind === "setlist"
      ? hasSetlistDraft(current.library, current.path, undefined, current.owner)
      : false;
  });

  const label = $derived(
    sessionPage
      ? following
        ? m.following()
        : m.notFollowingTapToFollow()
      : current?.kind === "session"
        ? m.backToSession({ name: current.name })
        : current?.kind === "setlist"
          ? m.backToSetlist({ name: current.name })
          : m.appName(),
  );

  const icon = $derived(
    sessionPage
      ? following
        ? Link
        : Unlink
      : current?.kind === "setlist"
        ? ListMusic
        : Radio,
  );

  const buttonClass = $derived(
    (sessionPage && following) || hasUnsavedDraft
      ? "h-9 min-h-9 w-9 min-w-9 text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-950 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
      : "h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10",
  );

  onMount(() => {
    let validatedRoom = "";
    const unsubscribe = currentListStore.subscribe((value) => {
      current = value;
      if (!value || value.kind !== "session") {
        validatedRoom = "";
      } else if (value.room !== validatedRoom) {
        validatedRoom = value.room;
        void validateCurrentSession();
      }
    });
    const validateWhenOnline = () => {
      if (current?.kind === "session") void validateCurrentSession();
    };
    const handleDraftUpdate = () => {
      draftRevision += 1;
    };
    window.addEventListener("online", validateWhenOnline);
    window.addEventListener(setlistDraftUpdatedEvent, handleDraftUpdate);
    window.addEventListener("storage", handleDraftUpdate);
    return () => {
      unsubscribe();
      window.removeEventListener("online", validateWhenOnline);
      window.removeEventListener(setlistDraftUpdatedEvent, handleDraftUpdate);
      window.removeEventListener("storage", handleDraftUpdate);
    };
  });

  const currentHref = $derived.by(() => {
    if (!current) return undefined;
    return current.kind === "session"
      ? resolve("/session/[room]#follow=1", { room: current.room })
      : resolve("/lib/[library]/setlist/[...path]", {
          library: current.library,
          path: current.path,
        });
  });

  function returnToList() {
    if (sessionPage) onSync?.();
  }
</script>

{#if current && (sessionPage || !onCurrentPage)}
  <span class="relative inline-flex">
    {#if sessionPage}
      <IconButton
        {icon}
        {label}
        title={label}
        class={buttonClass}
        pressed={following}
        disabled={ended}
        onclick={returnToList}
      />
    {:else if currentHref}
      <IconLink
        {icon}
        {label}
        title={label}
        class={buttonClass}
        href={currentHref}
      />
    {/if}
    {#if hasUnsavedDraft && !sessionPage}
      <span
        class="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-brand-600 ring-2 ring-white dark:ring-neutral-900"
        aria-hidden="true"
      ></span>
    {/if}
  </span>
{/if}
