<script lang="ts">
  import { onMount } from "svelte";
  import { apiErrorMessage } from "../api-errors.js";
  import * as m from "../paraglide/messages.js";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";

  interface DisplayGroupRow {
    id: string;
    name: string;
    displayClientIds: string[];
    castRoom?: string;
    room?: string;
    canCast?: boolean;
  }

  interface Props {
    room: string;
    active?: boolean;
  }

  let { room, active = true }: Props = $props();

  let groups = $state<DisplayGroupRow[]>([]);
  let loading = $state(false);
  let error = $state("");

  async function refresh() {
    if (!active) return;
    loading = true;
    error = "";
    try {
      const res = await fetch("/api/display-groups", { cache: "no-store" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: unknown;
        };
        error = apiErrorMessage(data.error, () => m.displayGroupsLoadFailed());
        return;
      }
      const data = (await res.json()) as
        DisplayGroupRow[] | { displayGroups?: DisplayGroupRow[] };
      const rows = Array.isArray(data) ? data : (data.displayGroups ?? []);
      groups = rows.map((group) => ({
        ...group,
        castRoom: group.castRoom ?? group.room,
      }));
    } catch {
      error = m.displayGroupsLoadFailed();
    } finally {
      loading = false;
    }
  }

  async function cast(groupId: string, targetRoom: string | null) {
    error = "";
    const res = await fetch(
      `/api/display-groups/${encodeURIComponent(groupId)}/session`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: targetRoom }),
      },
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: unknown;
      };
      error = apiErrorMessage(data.error, () => m.displayGroupCastForbidden());
      return;
    }
    await refresh();
  }

  $effect(() => {
    if (active) void refresh();
  });

  onMount(() => {
    if (active) void refresh();
  });
</script>

<section
  class="grid gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
>
  <div>
    <h3 class="text-sm font-semibold">{m.displayGroupsTitle()}</h3>
    <p class="text-xs text-neutral-500">
      {m.displayGroupCastingDescription()}
    </p>
  </div>

  {#if error}
    <p class="text-xs text-red-600" role="alert">{error}</p>
  {/if}

  {#if loading}
    <p class="text-xs text-neutral-500">{m.loadingDisplayGroups()}</p>
  {:else if groups.length === 0}
    <p class="text-xs text-neutral-500">
      {m.noDisplayGroupsConfigured()}
    </p>
  {:else}
    <ul class="grid gap-2">
      {#each groups as group (group.id)}
        <li
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
        >
          <div>
            <div class="flex items-center gap-2">
              <span class="font-medium">{group.name}</span>
              <Badge>
                {#if group.displayClientIds.length === 1}
                  {m.oneDisplayScreen()}
                {:else}
                  {m.displayScreens({ count: group.displayClientIds.length })}
                {/if}
              </Badge>
              {#if group.castRoom === room}
                <Badge>{m.casting()}</Badge>
              {/if}
            </div>
          </div>
          <div>
            {#if group.castRoom === room}
              <Button size="sm" onclick={() => cast(group.id, null)}>
                {m.uncastBlank()}
              </Button>
            {:else}
              <Button
                size="sm"
                variant="primary"
                onclick={() => cast(group.id, room)}
              >
                {m.castHere()}
              </Button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>
