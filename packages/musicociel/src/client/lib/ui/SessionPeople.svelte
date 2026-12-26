<script lang="ts">
  import { SESSION_ROLES } from "../../../protocol/rights.js";
  import * as m from "../paraglide/messages.js";
  import { rightLabel } from "../rights-labels.js";
  import ScopeAccessList from "./ScopeAccessList.svelte";

  interface Participant {
    id: string;
    name: string;
    role?: string;
    rights?: string[];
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
</script>

<div class="grid gap-4">
  <section class="grid gap-2">
    <h3 class="text-sm font-semibold">
      {m.connectedParticipants({ count: participants.length })}
    </h3>
    {#if participants.length === 0}
      <p class="text-xs text-neutral-500">{m.noConnectedParticipants()}</p>
    {:else}
      <ul class="grid gap-1.5">
        {#each participants as person (person.id)}
          <li
            class="flex items-center justify-between rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
          >
            <span>{person.name}</span>
            <span class="text-xs text-neutral-500">
              {(person.rights ?? [person.role ?? "follower"])
                .map((role) => rightLabel(role, scope))
                .join(", ")}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  {#if canManageRights && active && !ended}
    <section
      class="grid gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
    >
      <h3 class="text-sm font-semibold">{m.sessionRoles()}</h3>
      <ScopeAccessList
        {scope}
        roles={SESSION_ROLES}
        kinds={["user", "group", "client"]}
        defaultRoles={["operator"]}
        {refreshVersion}
      />
    </section>
  {/if}
</div>
