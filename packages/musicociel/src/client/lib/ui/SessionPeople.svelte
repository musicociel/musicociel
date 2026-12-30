<script lang="ts">
  import type { LiveParticipant } from "@musicociel/live";
  import * as m from "../paraglide/messages.js";

  interface Props {
    participants?: LiveParticipant[];
  }

  let { participants = [] }: Props = $props();
</script>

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
          <span class="min-w-0 truncate">{person.name}</span>
          <span
            class={`ml-3 size-2 shrink-0 rounded-full ${
              person.online ? "bg-emerald-500" : "bg-neutral-400"
            }`}
            role="img"
            aria-label={person.online ? m.connected() : m.offline()}
            title={person.online ? m.connected() : m.offline()}
          ></span>
        </li>
      {/each}
    </ul>
  {/if}
</section>
