<script lang="ts">
  import { LoaderCircle } from "@lucide/svelte";
  import { SvelteMap } from "svelte/reactivity";
  import * as m from "#lib/paraglide/messages.js";
  import type { LiveParticipant } from "@musicociel/live";
  import StatusOverlay from "./StatusOverlay.svelte";

  interface GrantInfo {
    device: { id: string; name: string };
    rights: string[];
    links: string[];
  }

  interface Person {
    id: string;
    name: string;
    online: boolean;
    rights: string[];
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

  const editableRights = [
    "view",
    "setSong",
    "setSlide",
    "editPlan",
    "listParticipants",
    "manageRights",
    "share",
  ];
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
      });
    }
    for (const participant of participants) {
      const existing = values.get(participant.id);
      values.set(participant.id, {
        id: participant.id,
        name: participant.name,
        online: participant.online,
        rights: existing?.rights ?? [],
      });
    }
    return [...values.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  });

  function rightLabel(right: string): string {
    switch (right) {
      case "view":
        return m.rightView();
      case "setSong":
        return m.rightSetSong();
      case "setSlide":
        return m.rightSetSlide();
      case "editPlan":
        return m.rightEditPlan();
      case "listParticipants":
        return m.rightListParticipants();
      case "manageRights":
        return m.rightManageRights();
      case "share":
        return m.rightShare();
      default:
        return right;
    }
  }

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

  async function updateRight(person: Person, right: string, checked: boolean) {
    if (
      ended ||
      !canManageRights ||
      grantsLoadedScope !== scope ||
      loading ||
      busyDevice
    )
      return;
    const requestScope = scope;
    const nextRights = checked
      ? [...new Set([...person.rights, right])]
      : person.rights.filter((item) => item !== right);
    busyDevice = person.id;
    error = "";
    status = "";
    try {
      const response = await fetch("/api/auth/grants", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: requestScope,
          device: person.id,
          rights: nextRights,
        }),
      });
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
            <span
              class="flex h-4 w-4 shrink-0 items-center justify-center"
              role={busyDevice === person.id ? "status" : undefined}
              aria-label={busyDevice === person.id ? m.loading() : undefined}
            >
              {#if busyDevice === person.id}
                <LoaderCircle
                  size={14}
                  class="animate-spin"
                  aria-hidden="true"
                />
              {/if}
            </span>
          </div>
          {#if canManageRights}
            <fieldset class="grid grid-cols-2 gap-x-3 gap-y-1">
              <legend class="sr-only">{m.rights()}</legend>
              {#each editableRights as right (right)}
                <label class="flex min-h-8 items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={person.rights.includes(right)}
                    disabled={ended ||
                      grantsLoadedScope !== scope ||
                      loading ||
                      !rights.includes(right) ||
                      busyDevice === person.id ||
                      (person.id === currentDeviceId &&
                        right === "manageRights")}
                    onchange={(event) =>
                      void updateRight(
                        person,
                        right,
                        event.currentTarget.checked,
                      )}
                    class="h-4 w-4 accent-brand-700"
                  />
                  <span>{rightLabel(right)}</span>
                </label>
              {/each}
            </fieldset>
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
