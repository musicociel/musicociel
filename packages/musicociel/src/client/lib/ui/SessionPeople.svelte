<script lang="ts">
  import { onMount } from "svelte";
  import { SESSION_ROLES } from "../../../protocol/rights.js";
  import Button from "./Button.svelte";
  import RightsPicker from "./RightsPicker.svelte";

  interface Participant {
    id: string;
    name: string;
    role?: string;
    rights?: string[];
  }

  interface GrantRow {
    subject: string;
    roles: string[];
  }

  interface Props {
    scope: string;
    rights?: string[];
    participants?: Participant[];
    currentDeviceId?: string;
    canManageRights?: boolean;
    active?: boolean;
    ended?: boolean;
    refreshVersion?: number;
  }

  let {
    scope,
    participants = [],
    canManageRights = false,
    active = true,
    ended = false,
    refreshVersion = 0,
  }: Props = $props();

  let grants = $state<GrantRow[]>([]);
  let newSubject = $state("");
  let newRoles = $state<string[]>(["operator"]);
  let error = $state("");

  async function refresh() {
    if (!active || ended || !canManageRights) return;
    error = "";
    const res = await fetch(
      `/api/auth/grants?scope=${encodeURIComponent(scope)}`,
      { cache: "no-store" },
    );
    if (res.ok) {
      const data = (await res.json()) as { grants: GrantRow[] };
      grants = data.grants ?? [];
    }
  }

  async function setGrant(subject: string, roles: string[]) {
    error = "";
    const res = await fetch("/api/auth/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, scope, roles }),
    });
    if (!res.ok) {
      error = "Could not update session role.";
      return;
    }
    await refresh();
  }

  async function addSubject(event: Event) {
    event.preventDefault();
    const subject = newSubject.trim();
    if (!subject) return;
    await setGrant(subject, newRoles);
    newSubject = "";
    newRoles = ["operator"];
  }

  $effect(() => {
    void refreshVersion;
    if (active && !ended) void refresh();
  });

  onMount(() => {
    if (active && !ended) void refresh();
  });
</script>

<div class="grid gap-4">
  {#if error}
    <p class="text-xs text-red-600" role="alert">{error}</p>
  {/if}

  <section class="grid gap-2">
    <h3 class="text-sm font-semibold">Connected ({participants.length})</h3>
    {#if participants.length === 0}
      <p class="text-xs text-neutral-500">No connected participants.</p>
    {:else}
      <ul class="grid gap-1.5">
        {#each participants as person (person.id)}
          <li
            class="flex items-center justify-between rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
          >
            <span>{person.name}</span>
            <span class="text-xs text-neutral-500">
              {(person.rights ?? []).join(", ") || "follower"}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  {#if canManageRights && !ended}
    <section
      class="grid gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
    >
      <h3 class="text-sm font-semibold">Session Roles</h3>
      <form class="grid gap-2" onsubmit={addSubject}>
        <input
          type="text"
          placeholder="Subject (user:<id>, group:<id>, client:<id>)"
          bind:value={newSubject}
          class="min-h-9 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          required
        />
        <RightsPicker
          {scope}
          availableRights={SESSION_ROLES}
          bind:selected={newRoles}
        />
        <div>
          <Button type="submit" size="sm" variant="primary">Grant role</Button>
        </div>
      </form>

      {#if grants.length > 0}
        <ul class="grid gap-2">
          {#each grants as row (row.subject)}
            <li
              class="flex items-center justify-between rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
            >
              <div>
                <code class="text-xs">{row.subject}</code>
                <span class="ml-2 text-xs text-neutral-500">
                  {row.roles.join(", ")}
                </span>
              </div>
              <Button
                size="sm"
                variant="danger"
                onclick={() => setGrant(row.subject, [])}
              >
                Remove
              </Button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</div>
