<script lang="ts">
  import * as m from "../paraglide/messages.js";
  import { rightLabel } from "../rights-labels.js";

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
  }

  let {
    scope,
    participants = [],
    canManageRights = false,
    active = true,
    ended = false,
  }: Props = $props();
</script>

<!-- Canonical /auth pages are server routes outside the SvelteKit router. -->
<!-- eslint-disable svelte/no-navigation-without-resolve -->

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
    <a
      class="inline-flex min-h-10 items-center justify-center rounded-lg border border-neutral-200 px-4 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
      href={`/auth/access?scope=${encodeURIComponent(scope)}`}
    >
      {m.manageAccess()}
    </a>
  {/if}
</div>
