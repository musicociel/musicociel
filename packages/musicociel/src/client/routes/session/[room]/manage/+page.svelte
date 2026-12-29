<script lang="ts">
  import { getContext } from "svelte";
  import { resolve } from "$app/paths";
  import { X } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import {
    isLoopbackHostname,
    onlyLoopbackServerUrls,
  } from "#lib/session-links";
  import MoreMenu from "#lib/ui/MoreMenu.svelte";
  import PageHeader from "#lib/ui/PageHeader.svelte";
  import SessionDisplays from "#lib/ui/SessionDisplays.svelte";
  import SessionPeople from "#lib/ui/SessionPeople.svelte";
  import StatusOverlay from "@musicociel/ui/StatusOverlay.svelte";
  import { useReturnToParent } from "../../../return-to-parent.js";
  import { SESSION_MANAGE, type SessionManage } from "../context.js";

  const session = getContext<SessionManage>(SESSION_MANAGE);
  const parentHref = $derived(
    resolve("/session/[room]", { room: session.room }),
  );
  const leave = useReturnToParent("/session/[room]", () => parentHref);
  let selectedTab = $state("share");
  const tabs = $derived(
    session.ended
      ? []
      : [
          ...(session.canShare ? [{ id: "share", label: m.share() }] : []),
          ...(session.canListParticipants
            ? [{ id: "people", label: m.people() }]
            : []),
        ],
  );
  const tab = $derived(
    tabs.find((item) => item.id === selectedTab)?.id ?? tabs[0]?.id,
  );
  const showLanAddressSelector = $derived(
    isLoopbackHostname(location.hostname) && session.serverUrls.length > 1,
  );
</script>

<svelte:head>
  <title>{m.sessionManage()} · {m.appName()}</title>
</svelte:head>

<div
  class="flex h-dvh min-h-0 flex-col bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100"
>
  <PageHeader>
    <h1 class="min-w-0 flex-1 truncate text-sm font-semibold md:text-base">
      {m.sessionManage()}
    </h1>
    <!-- eslint-disable svelte/no-navigation-without-resolve -->
    <a
      class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-neutral-300 dark:hover:bg-neutral-800"
      href={parentHref}
      aria-label={m.closeSessionManage()}
      title={m.closeSessionManage()}
      onclick={(event) => {
        event.preventDefault();
        leave();
      }}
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
      {#if tab}
        <div
          class="grid min-w-0 grid-flow-col auto-cols-fr gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900"
          role="tablist"
          aria-label={m.sessionManage()}
        >
          {#each tabs as item (item.id)}
            <button
              type="button"
              id={`session-${item.id}-button`}
              role="tab"
              aria-selected={tab === item.id}
              aria-controls={`session-${item.id}-tab`}
              class={`min-h-10 min-w-0 rounded-md px-2 text-sm font-medium transition-colors ${
                tab === item.id
                  ? "bg-white text-brand-800 shadow-sm dark:bg-neutral-800 dark:text-brand-200"
                  : "text-neutral-600 hover:bg-white/70 dark:text-neutral-300 dark:hover:bg-neutral-800"
              }`}
              onclick={() => (selectedTab = item.id)}
            >
              {item.label}
            </button>
          {/each}
        </div>
      {/if}
      {#if tab === "share"}
        <div
          id="session-share-tab"
          class="grid min-w-0 gap-4"
          role="tabpanel"
          aria-labelledby="session-share-button"
        >
          {#if onlyLoopbackServerUrls(session.serverUrls)}
            <p class="text-sm text-amber-800 dark:text-amber-200" role="note">
              {m.loopbackServerHint()}
            </p>
          {/if}
          {#if showLanAddressSelector}
            <label class="grid gap-1">
              <span
                class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
              >
                {m.followAddress()}
              </span>
              <select
                value={session.selectedServerUrl}
                onchange={(event) =>
                  session.selectServerUrl(event.currentTarget.value)}
                class="min-h-10 min-w-0 rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              >
                {#each session.serverUrls as url (url)}
                  <option value={url}>{url}</option>
                {/each}
              </select>
            </label>
          {/if}
          <!-- Canonical /auth pages are server routes outside the SvelteKit router. -->
          <!-- eslint-disable svelte/no-navigation-without-resolve -->
          <a
            class="inline-flex min-h-10 items-center justify-center rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"
            href={`/auth/access?scope=${encodeURIComponent(session.scope)}`}
          >
            {m.manageAccess()}
          </a>
          <!-- eslint-enable svelte/no-navigation-without-resolve -->
          <SessionDisplays room={session.room} active />
        </div>
      {:else if tab === "people"}
        <div
          id="session-people-tab"
          class="grid gap-4"
          role="tabpanel"
          aria-labelledby="session-people-button"
        >
          <SessionPeople
            scope={session.scope}
            rights={session.rights}
            participants={session.participants}
            currentDeviceId={session.currentDeviceId}
            canManageRights={session.canManageRights}
            active
            ended={session.ended}
          />
        </div>
      {:else}
        <p class="relative min-h-10 text-sm">
          {#if !session.ready}
            <StatusOverlay loadingText={m.loading()} loading />
          {:else if session.ended}
            {m.sessionEnded()}
          {:else}
            {m.forbidden()}
          {/if}
        </p>
      {/if}
    </div>
  </div>
</div>
