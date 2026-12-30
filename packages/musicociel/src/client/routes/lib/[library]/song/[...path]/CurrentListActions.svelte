<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import { CirclePlay, CirclePlus, ListPlus } from "@lucide/svelte";
  import type { SongMetadata } from "@musicociel/chordpro";
  import { connectivityState } from "#lib/connectivity.svelte";
  import {
    addToCurrentSetlist,
    buildInlineSessionEntry,
    currentListStore,
    type CurrentListRecord,
  } from "#lib/current-list";
  import {
    addToCurrentSession,
    loadCurrentSessionPlan,
    makeCurrentInSession,
    type CurrentSessionRecord,
  } from "#lib/current-session";
  import { isLocalLibraryId } from "#lib/local-repositories";
  import { isLocalSessionId } from "#lib/local-sessions";
  import {
    sessionCapabilitiesFromRoles,
    sessionSnapshotUpdatedEvent,
    sessionSongActions,
  } from "#lib/session-state";
  import * as m from "#lib/paraglide/messages.js";
  import IconButton from "@musicociel/ui/IconButton.svelte";

  interface Props {
    library: string;
    path: string;
    metadata: SongMetadata;
    baseCommit: string;
    loading: boolean;
    error: string;
    onError: (message: string) => void;
  }

  let {
    library,
    path,
    metadata: info,
    baseCommit,
    loading,
    error,
    onError,
  }: Props = $props();

  let currentList = $state<CurrentListRecord | null>(null);
  const currentSession = $derived(
    currentList?.kind === "session" ? currentList : null,
  );
  const currentSetlist = $derived(
    currentList?.kind === "setlist" ? currentList : null,
  );
  let addingToSetlist = $state(false);
  let currentSessionPlan = $state<
    Awaited<ReturnType<typeof loadCurrentSessionPlan>> | undefined
  >(undefined);
  let sessionPlanLookup = 0;
  const currentSessionIsLocal = $derived(
    isLocalSessionId(currentSession?.room),
  );
  const currentSessionOffline = $derived(
    !currentSessionIsLocal &&
      (connectivityState.server === "offline" ||
        (typeof navigator !== "undefined" && !navigator.onLine)),
  );
  const canAddSongToCurrentSession = $derived(
    !currentSessionOffline &&
      (currentSessionIsLocal ||
        isLocalLibraryId(library) ||
        Boolean(baseCommit)),
  );
  const currentSessionActions = $derived(
    !loading && !error && currentSession && currentSessionPlan
      ? sessionSongActions(
          currentSessionPlan.plan,
          currentSessionPlan.liveEntryId,
          { library, path },
          sessionCapabilitiesFromRoles(currentSession.roles),
        )
      : undefined,
  );

  function refreshCurrentSessionPlan(
    session: CurrentSessionRecord | null = currentSession,
  ) {
    if (!session) {
      currentSessionPlan = undefined;
      return undefined;
    }
    const lookup = ++sessionPlanLookup;
    currentSessionPlan = undefined;
    void loadCurrentSessionPlan()
      .then((plan) => {
        if (
          lookup === sessionPlanLookup &&
          currentSession?.room === session.room
        )
          currentSessionPlan = plan;
      })
      .catch(() => {});
    return lookup;
  }

  $effect(() => {
    const session = currentSession;
    const requestedLibrary = library;
    const requestedPath = path;
    if (!session || !requestedLibrary || !requestedPath) {
      currentSessionPlan = undefined;
      return;
    }
    const lookup = refreshCurrentSessionPlan(session);
    return () => {
      if (lookup !== undefined && lookup === sessionPlanLookup)
        sessionPlanLookup += 1;
    };
  });

  async function updateCurrentSession(makeCurrent: boolean) {
    if (!currentSession || !canAddSongToCurrentSession) return;
    try {
      let href: string;
      if (!currentSessionIsLocal && isLocalLibraryId(library)) {
        const inlineEntry = await buildInlineSessionEntry("temp", {
          library,
          path,
          title: info.title,
          artist: info.artist,
        });
        href = await addToCurrentSession(
          {
            leadsheet: inlineEntry.leadsheet!,
            title: inlineEntry.title,
            artist: inlineEntry.artist,
          },
          makeCurrent,
        );
      } else {
        href = await addToCurrentSession(
          { library, path, commit: baseCommit || "local" },
          makeCurrent,
        );
      }
      await goto(resolve(href.slice(1) as `session/${string}`));
    } catch {
      // Handled by toast in addToCurrentSession
    }
  }

  async function addSongToCurrentSetlist() {
    if (!currentSetlist?.canEdit || addingToSetlist) return;
    addingToSetlist = true;
    try {
      await addToCurrentSetlist({
        library,
        path,
        title: info.title,
        artist: info.artist,
      });
    } catch {
      onError(m.error());
    } finally {
      addingToSetlist = false;
    }
  }

  function makeCurrentInCurrentSession(entryId: string) {
    void makeCurrentInSession(entryId)
      .then((href) => goto(resolve(href.slice(1) as `session/${string}`)))
      .catch(() => {});
  }

  onMount(() => {
    const unsubscribe = currentListStore.subscribe((value) => {
      currentList = value;
      currentSessionPlan = undefined;
    });
    const refreshCurrentPlan = () => {
      if (document.visibilityState === "visible") refreshCurrentSessionPlan();
    };
    const handleSnapshotUpdate = (event: Event) => {
      const room = (event as Event & { detail?: { room?: string } }).detail
        ?.room;
      if (room && room === currentSession?.room) refreshCurrentSessionPlan();
    };
    const handleStorage = (event: Event) => {
      const key = (event as Event & { key?: string }).key;
      if (currentSession && key === `musicociel.session.${currentSession.room}`)
        refreshCurrentSessionPlan();
    };
    window.addEventListener("focus", refreshCurrentPlan);
    document.addEventListener("visibilitychange", refreshCurrentPlan);
    window.addEventListener(sessionSnapshotUpdatedEvent, handleSnapshotUpdate);
    window.addEventListener("storage", handleStorage);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", refreshCurrentPlan);
      document.removeEventListener("visibilitychange", refreshCurrentPlan);
      window.removeEventListener(
        sessionSnapshotUpdatedEvent,
        handleSnapshotUpdate,
      );
      window.removeEventListener("storage", handleStorage);
    };
  });
</script>

{#if currentSetlist?.canEdit && !loading && !error}
  <IconButton
    icon={ListPlus}
    label={m.addToSetlist()}
    title={m.addToSetlist()}
    class="h-8 min-h-8 w-8 min-w-8"
    disabled={addingToSetlist}
    onclick={() => void addSongToCurrentSetlist()}
  />
{:else if currentSession && currentSessionPlan && currentSessionActions}
  {#if currentSessionActions.inPlan}
    {#if currentSessionActions.makeCurrent && currentSessionActions.makeCurrentEntryId}
      <IconButton
        icon={CirclePlay}
        label={m.makeCurrent()}
        title={currentSessionOffline
          ? m.currentSessionOffline()
          : m.makeCurrent()}
        class="h-8 min-h-8 w-8 min-w-8"
        disabled={currentSessionOffline}
        onclick={() =>
          makeCurrentInCurrentSession(
            currentSessionActions.makeCurrentEntryId!,
          )}
      />
    {/if}
  {:else if currentSessionActions.addToPlan}
    <IconButton
      icon={ListPlus}
      label={m.addToPlan()}
      title={currentSessionOffline ? m.currentSessionOffline() : m.addToPlan()}
      class="h-8 min-h-8 w-8 min-w-8"
      disabled={!canAddSongToCurrentSession}
      onclick={() => updateCurrentSession(false)}
    />
    {#if currentSessionActions.addAndMakeCurrent}
      <IconButton
        icon={CirclePlus}
        label={m.addAndMakeCurrent()}
        title={currentSessionOffline
          ? m.currentSessionOffline()
          : m.addAndMakeCurrent()}
        class="h-8 min-h-8 w-8 min-w-8"
        disabled={!canAddSongToCurrentSession}
        onclick={() => updateCurrentSession(true)}
      />
    {/if}
  {/if}
{/if}
