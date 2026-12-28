<script lang="ts">
  import { confirmAction } from "#lib/confirm.svelte";
  import { onMount } from "svelte";
  import type { DirectoryEntry } from "@musicociel/auth";
  import type { ListedClient } from "@musicociel/auth/server";
  import { formatDateTime } from "../../format-date.js";
  import * as m from "../../paraglide/messages.js";
  import { PagedList } from "../../paged-list.svelte.js";
  import Badge from "../Badge.svelte";
  import Button from "../Button.svelte";
  import PagedListView from "../PagedList.svelte";
  import ScopeAccessList from "../ScopeAccessList.svelte";
  import SubjectAccess from "../SubjectAccess.svelte";
  import SubjectChip from "../SubjectChip.svelte";
  import PairingDrawer from "./PairingDrawer.svelte";

  interface DisplayGroupRow {
    id: string;
    name: string;
    displayClientIds: string[];
    displays: Array<{ id: string; code: string; label: string; mode: string }>;
    room?: string;
    sessionTitle?: string;
    sessionCreated?: string;
  }

  const clients = new PagedList<ListedClient>("/api/auth/clients");
  let displayGroups = $state<DisplayGroupRow[]>([]);
  let createName = $state("");
  let pairingOpen = $state(false);
  let reconnectClientId = $state<string | undefined>(undefined);
  let expandedClient = $state<string | undefined>(undefined);
  let displayChoice = $state<Record<string, string>>({});
  let error = $state("");

  async function refreshDisplayGroups() {
    const response = await fetch("/api/display-groups", { cache: "no-store" });
    if (response.ok)
      displayGroups = (await response.json()) as DisplayGroupRow[];
  }

  async function createDisplayGroup(event: Event) {
    event.preventDefault();
    error = "";
    const response = await fetch("/api/display-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: createName.trim() }),
    });
    if (!response.ok) {
      error = "group_create_failed";
      return;
    }
    createName = "";
    await refreshDisplayGroups();
  }

  async function setDisplays(group: DisplayGroupRow, ids: string[]) {
    const response = await fetch(
      `/api/display-groups/${encodeURIComponent(group.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayClientIds: ids }),
      },
    );
    if (!response.ok) {
      error = "group_update_failed";
      return;
    }
    await refreshDisplayGroups();
  }

  async function reloadClients() {
    await clients.reload();
    while (clients.hasMore && !clients.error) {
      const count = clients.items.length;
      await clients.loadMore();
      if (clients.items.length === count) break;
    }
  }

  async function deleteDisplayGroup(group: DisplayGroupRow) {
    const confirmed = await confirmAction({
      title: group.name,
      message: m.confirmDeleteGroup({ name: group.name }),
      confirmLabel: m.delete(),
    });
    if (!confirmed) return;
    const response = await fetch(
      `/api/display-groups/${encodeURIComponent(group.id)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      error = "group_delete_failed";
      return;
    }
    await refreshDisplayGroups();
  }

  async function revokeClient(client: ListedClient["client"]) {
    const confirmed = await confirmAction({
      title: client.label,
      message: m.confirmRevokeDevice({ name: client.label }),
      confirmLabel: m.revoke(),
    });
    if (!confirmed) return;
    const response = await fetch(
      `/api/auth/clients/${encodeURIComponent(client.id)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      error = "client_revoke_failed";
      return;
    }
    await Promise.all([reloadClients(), refreshDisplayGroups()]);
  }

  function clientEntry(
    display: DisplayGroupRow["displays"][number],
  ): DirectoryEntry {
    return {
      subject: `client:${display.id}`,
      kind: "client",
      name: display.label,
    };
  }

  function availableDevicesFor(group: DisplayGroupRow) {
    return clients.items
      .map((row) => row.client)
      .filter((client) => !group.displayClientIds.includes(client.id));
  }

  function openPairing(reconnectId?: string) {
    reconnectClientId = reconnectId;
    pairingOpen = true;
  }

  onMount(() => {
    void Promise.all([reloadClients(), refreshDisplayGroups()]);
  });
</script>

<div class="grid min-w-0 gap-5">
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {error === "group_create_failed"
        ? m.displayGroupCreateFailed()
        : error === "group_delete_failed"
          ? m.displayGroupDeleteFailed()
          : error === "client_revoke_failed"
            ? m.clientRevokeFailed()
            : m.displayGroupUpdateFailed()}
    </p>
  {/if}
  <section
    class="grid min-w-0 gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-base font-semibold">{m.displayGroupsTitle()}</h2>
      <form class="flex min-w-0 flex-wrap gap-2" onsubmit={createDisplayGroup}>
        <input
          required
          placeholder={m.displayGroupName()}
          bind:value={createName}
          class="min-h-9 min-w-0 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
        <Button type="submit" size="sm" variant="primary">
          {m.createDisplayGroup()}
        </Button>
      </form>
    </div>
    {#if displayGroups.length === 0}
      <p class="text-sm text-neutral-500">{m.noDisplayGroups()}</p>
    {:else}
      <ul class="grid min-w-0 gap-3">
        {#each displayGroups as group (group.id)}
          <li
            class="grid min-w-0 gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="font-medium">{group.name}</h3>
              <Button
                size="sm"
                variant="danger"
                onclick={() => void deleteDisplayGroup(group)}
              >
                {m.delete()}
              </Button>
            </div>
            {#if group.displays.length === 0}
              <p class="text-xs text-neutral-500">{m.noDisplaysInGroup()}</p>
            {:else}
              <div class="flex min-w-0 flex-wrap gap-2">
                {#each group.displays as display (display.id)}
                  <div class="flex items-center gap-1">
                    <SubjectChip
                      entry={clientEntry(display)}
                      onRemove={() =>
                        void setDisplays(
                          group,
                          group.displayClientIds.filter(
                            (id) => id !== display.id,
                          ),
                        )}
                    />
                    <span class="text-xs text-neutral-500">
                      {m.displayModeCode({
                        mode: display.mode === "obs" ? m.obs() : m.projector(),
                        code: display.code,
                      })}
                    </span>
                  </div>
                {/each}
              </div>
            {/if}
            {#if availableDevicesFor(group).length > 0}
              <div class="flex min-w-0 flex-wrap gap-2">
                <label class="sr-only" for={`display-choice-${group.id}`}>
                  {m.addDisplay()}
                </label>
                <select
                  id={`display-choice-${group.id}`}
                  value={displayChoice[group.id] ?? ""}
                  onchange={(event) =>
                    (displayChoice = {
                      ...displayChoice,
                      [group.id]: event.currentTarget.value,
                    })}
                  class="min-h-9 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                >
                  <option value="">{m.addDisplay()}</option>
                  {#each availableDevicesFor(group) as device (device.id)}
                    <option value={device.id}>
                      {device.label} · {device.code}
                    </option>
                  {/each}
                </select>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!displayChoice[group.id]}
                  onclick={() => {
                    const id = displayChoice[group.id];
                    if (id) {
                      void setDisplays(group, [...group.displayClientIds, id]);
                      displayChoice = { ...displayChoice, [group.id]: "" };
                    }
                  }}
                >
                  {m.addDisplay()}
                </Button>
              </div>
            {/if}
            {#if group.room}
              <Badge>
                {m.currentCastSession({
                  name:
                    group.sessionTitle ||
                    (group.sessionCreated
                      ? m.sessionAt({
                          date: formatDateTime(group.sessionCreated),
                        })
                      : group.room),
                })}
              </Badge>
            {/if}
            <div class="grid gap-2">
              <h4 class="text-sm font-semibold">{m.whoCanCast()}</h4>
              <ScopeAccessList
                scope={`displayGroup:${group.id}`}
                roles={["cast"]}
                kinds={["user", "group", "client"]}
                defaultRoles={["cast"]}
              />
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section
    class="grid min-w-0 gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-base font-semibold">{m.pairedDevicesTitle()}</h2>
      <Button variant="primary" onclick={() => openPairing()}>
        {m.pairDevice()}
      </Button>
    </div>
    <PagedListView
      list={clients}
      placeholder={m.searchDevices()}
      emptyText={m.noPairedDevices()}
      key={(row) => row.client.id}
    >
      {#snippet row(row: ListedClient)}
        <article
          class="grid min-w-0 gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
        >
          <div
            class="flex min-w-0 flex-wrap items-center justify-between gap-3"
          >
            <div class="grid min-w-0 gap-1">
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <span class="truncate font-medium">{row.client.label}</span>
                {#if displayGroups.some( (group) => group.displayClientIds.includes(row.client.id) )}
                  <Badge>{m.screen()}</Badge>
                {/if}
                <Badge>{row.client.code}</Badge>
              </div>
              <span class="text-xs text-neutral-500">
                {m.lastSeen({
                  date: formatDateTime(row.client.lastSeen),
                })}
              </span>
              <SubjectAccess subject={`client:${row.client.id}`} summary />
            </div>
            <div class="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onclick={() =>
                  (expandedClient =
                    expandedClient === row.client.id
                      ? undefined
                      : row.client.id)}
              >
                {m.access()}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onclick={() => openPairing(row.client.id)}
              >
                {m.reconnectDevice()}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onclick={() => void revokeClient(row.client)}
              >
                {m.revoke()}
              </Button>
            </div>
          </div>
          {#if expandedClient === row.client.id}
            <SubjectAccess subject={`client:${row.client.id}`} />
          {/if}
        </article>
      {/snippet}
    </PagedListView>
  </section>
</div>

{#if pairingOpen}
  <PairingDrawer
    {displayGroups}
    {reconnectClientId}
    onClose={() => (pairingOpen = false)}
    onComplete={() =>
      void Promise.all([reloadClients(), refreshDisplayGroups()])}
  />
{/if}
