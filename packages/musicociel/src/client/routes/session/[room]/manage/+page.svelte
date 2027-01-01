<script lang="ts">
  import { getContext } from "svelte";
  import { resolve } from "$app/paths";
  import { X } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import { navigationClick } from "@musicociel/ui/navigation-click.js";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import SessionDisplays from "#lib/ui/SessionDisplays.svelte";
  import SessionPeople from "#lib/ui/SessionPeople.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";
  import { useBackOrFallback } from "../../../back-or-fallback.js";
  import { SESSION_MANAGE, type SessionManage } from "../context.js";

  const session = getContext<SessionManage>(SESSION_MANAGE);
  const parentHref = $derived(
    resolve("/session/[room]", { room: session.room }),
  );
  const leave = useBackOrFallback(() => parentHref);
</script>

<svelte:head>
  <title>{m.sessionActivity()} · {m.appName()}</title>
</svelte:head>

<div
  class="flex h-full min-h-0 flex-col bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
>
  <PageHeader>
    <h1 class="min-w-0 flex-1 truncate text-sm font-semibold md:text-base">
      {m.sessionActivity()}
    </h1>
    <!-- eslint-disable svelte/no-navigation-without-resolve -->
    <a
      class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
      href={parentHref}
      aria-label={m.closeSessionManage()}
      title={m.closeSessionManage()}
      onclick={(event) => navigationClick(event, leave)}
    >
      <X size={18} aria-hidden="true" />
    </a>
    <!-- eslint-enable svelte/no-navigation-without-resolve -->
    <MoreMenu />
  </PageHeader>

  <div class="relative min-h-0 flex-1 overflow-y-auto">
    <div class="mx-auto grid w-full max-w-2xl min-w-0 gap-5 p-4">
      {#if session.message}
        <div class="relative h-0">
          <StatusOverlay loadingText={m.loading()} error={session.message} />
        </div>
      {/if}
      {#if !session.ready}
        <p class="relative min-h-10 text-sm">
          <StatusOverlay loadingText={m.loading()} loading />
        </p>
      {:else if session.ended}
        <p class="min-h-10 text-sm">{m.sessionEnded()}</p>
      {:else if !session.canOpen}
        <p class="min-h-10 text-sm">{m.forbidden()}</p>
      {:else}
        <SessionDisplays room={session.room} active />
        <SessionPeople participants={session.participants} />
      {/if}
    </div>
  </div>
</div>
