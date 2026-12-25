<script lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  import * as m from "#lib/paraglide/messages.js";
  import type { LiveParticipant } from "@musicociel/live";
  import { rightLabel } from "../rights-labels.js";
  import { diffRights } from "../access-links.js";
  import { SESSION_RIGHTS } from "../../../protocol/rights.js";
  import RightsPicker from "./RightsPicker.svelte";
  import StatusOverlay from "./StatusOverlay.svelte";

  interface GrantInfo {
    device: { id: string; name: string };
    rights: string[];
    links: string[];
    protected: boolean;
  }

  interface Person {
    id: string;
    name: string;
    online: boolean;
    rights: string[];
    protected: boolean;
  }

  interface Props {
    scope: string;
    rights: string[];
    participants: LiveParticipant[];
    currentDeviceId: string;
    canManageRights: boolean;
    active?: boolean;
    ended?: boolean;
    refreshVersion?: number;
  }

  let {
    scope,
    rights,
    participants,
    currentDeviceId,
    canManageRights,
    active = true,
    ended = false,
    refreshVersion = 0,
  }: Props = $props();

  let grants = $state<GrantInfo[]>([]);
  let grantsLoadedScope = $state("");
  let loading = $state(false);
  let busyDevice = $state("");
  let error = $state("");
  let status = $state("");
  let loadGeneration = 0;

  const people = $derived.by(() => {
    const values = new SvelteMap<string, Person>();
    for (const grant of grants) {
      values.set(grant.device.id, {
        id: grant.device.id,
        name: grant.device.name,
        online: participants.some(({ id }) => id === grant.device.id),
        rights: grant.rights,
        protected: grant.protected,
      });
    }
    for (const participant of participants) {
      const existing = values.get(participant.id);
      values.set(participant.id, {
        id: participant.id,
        name: participant.name,
        online: participant.online,
        rights: existing?.rights ?? [],
        protected: existing?.protected ?? false,
      });
    }
    return [...values.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  });

  async function loadGrants(requestScope: string) {
    if (!canManageRights || ended) return;
    const requestGeneration = ++loadGeneration;
    loading = true;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/grants?scope=${encodeURIComponent(requestScope)}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Could not load session grants");
      const nextGrants = (await response.json()) as GrantInfo[];
      if (requestGeneration !== loadGeneration || scope !== requestScope)
        return;
      grants = nextGrants;
      grantsLoadedScope = requestScope;
    } catch {
      if (requestGeneration !== loadGeneration || scope !== requestScope)
        return;
      grantsLoadedScope = "";
      error = m.error();
    } finally {
      if (requestGeneration === loadGeneration) loading = false;
    }
  }

  async function updateRights(person: Person, nextRights: string[]) {
    if (
      ended ||
      !canManageRights ||
      grantsLoadedScope !== scope ||
      loading ||
      busyDevice
    )
      return;
    const requestScope = scope;
    const changes = diffRights(person.rights, nextRights);
    if (!changes.add.length && !changes.remove.length) return;
    busyDevice = person.id;
    error = "";
    status = "";
    try {
      const response = await fetch(
        `/api/auth/devices/${encodeURIComponent(person.id)}/grants`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: requestScope,
            ...changes,
          }),
        },
      );
      if (!response.ok) throw new Error("Could not update session rights");
      status = m.accessUpdated();
      await loadGrants(requestScope);
    } catch {
      error = m.error();
    } finally {
      busyDevice = "";
    }
  }

  $effect(() => {
    void refreshVersion;
    const requestScope = scope;
    if (active && canManageRights && !ended) {
      grantsLoadedScope = "";
      void loadGrants(requestScope);
    }
  });
</script>

<div class="relative grid min-w-0 gap-3">
  <StatusOverlay {loading} {status} {error} />
  {#if people.length}
    <ul class="grid gap-2">
      {#each people as person (person.id)}
        <li
          class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div class="flex min-w-0 items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="truncate text-sm font-semibold">
                {person.name}
                {#if person.id === currentDeviceId}
                  <span class="ml-1 text-xs font-normal text-neutral-500">
                    ({m.you()})
                  </span>
                {/if}
              </p>
              <p class="text-xs text-neutral-500 dark:text-neutral-400">
                {person.online ? m.connected() : m.disconnected()}
              </p>
            </div>
          </div>
          {#if canManageRights}
            <RightsPicker
              {scope}
              available={rights}
              value={person.rights}
              disabled={ended ||
                grantsLoadedScope !== scope ||
                loading ||
                busyDevice === person.id}
              disabledRights={SESSION_RIGHTS.filter(
                (right) =>
                  !rights.includes(right) ||
                  (person.id === currentDeviceId && right === "admin") ||
                  (person.protected &&
                    right === "admin" &&
                    person.rights.includes(right)),
              )}
              onchange={(nextRights) => void updateRights(person, nextRights)}
            />
          {:else if person.rights.length}
            <div class="flex flex-wrap gap-1">
              {#each person.rights as right (right)}
                <span
                  class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                >
                  {rightLabel(right)}
                </span>
              {/each}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-sm text-neutral-500 dark:text-neutral-400">
      {m.noParticipants()}
    </p>
  {/if}
</div>
