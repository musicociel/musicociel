<script lang="ts">
  import { Monitor, MonitorPlay } from "@lucide/svelte";
  import { onMount } from "svelte";
  import * as m from "#lib/paraglide/messages.js";
  import StatusOverlay from "#lib/ui/StatusOverlay.svelte";
  import { hasDisplayAssignmentSessionRight } from "../../../protocol/rights.js";

  interface Display {
    id: string;
    name: string;
    mode?: "projector" | "obs";
    room?: string;
    sessionTitle?: string;
    busy?: boolean;
  }

  interface Session {
    id: string;
    rights: string[];
  }

  let { room, active }: { room: string; active: boolean } = $props();
  let displays = $state<Display[]>([]);
  let sessions = $state<Session[]>([]);
  let loading = $state(false);
  let error = $state("");
  let busyDisplay = $state("");

  async function load() {
    if (!active) return;
    loading = true;
    error = "";
    try {
      const [displaysResponse, sessionsResponse] = await Promise.all([
        fetch("/api/displays", { cache: "no-store" }),
        fetch("/api/sessions", { cache: "no-store" }),
      ]);
      if (!displaysResponse.ok || !sessionsResponse.ok)
        throw new Error("Could not load displays");
      displays = (await displaysResponse.json()) as Display[];
      sessions = (await sessionsResponse.json()) as Session[];
    } catch {
      error = m.displaysLoadFailed();
    } finally {
      loading = false;
    }
  }

  function canTakeOver(display: Display): boolean {
    if (display.busy) return false;
    if (!display.room || display.room === room) return true;
    const session = sessions.find((item) => item.id === display.room);
    return Boolean(session && hasDisplayAssignmentSessionRight(session.rights));
  }

  async function toggle(display: Display) {
    if (!canTakeOver(display) || busyDisplay) return;
    busyDisplay = display.id;
    error = "";
    try {
      const response = await fetch(
        `/api/displays/${encodeURIComponent(display.id)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room: display.room === room ? null : room,
          }),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        error =
          body.error === "display_busy"
            ? m.displayBusy()
            : m.displayAssignmentFailed();
        return;
      }
      await load();
    } catch {
      error = m.displayAssignmentFailed();
    } finally {
      busyDisplay = "";
    }
  }

  onMount(() => {
    const refresh = () => void load();
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  });

  $effect(() => {
    if (active) void load();
  });
</script>

<section class="grid gap-2" aria-labelledby="session-displays-heading">
  <h2
    id="session-displays-heading"
    class="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
  >
    {m.displays()}
  </h2>
  <div class="relative min-h-8">
    <StatusOverlay loading={loading && !displays.length} {error} />
    {#if displays.length}
      <ul class="grid gap-2">
        {#each displays as display (display.id)}
          <li
            class="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-white px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div class="min-w-0">
              <p class="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                {#if display.mode === "obs"}
                  <MonitorPlay size={15} aria-label={m.obs()} />
                {:else}
                  <Monitor size={15} aria-label={m.projector()} />
                {/if}
                <span class="truncate">{display.name}</span>
              </p>
              {#if display.room && display.room !== room}
                <p
                  class="truncate text-xs text-neutral-500 dark:text-neutral-400"
                >
                  {display.sessionTitle ?? m.anotherSession()}
                </p>
              {:else if display.busy}
                <p class="text-xs text-neutral-500 dark:text-neutral-400">
                  {m.anotherSession()}
                </p>
              {/if}
              {#if !canTakeOver(display) && display.room !== room}
                <p class="text-xs text-amber-700 dark:text-amber-300">
                  {m.displayBusy()}
                </p>
              {/if}
            </div>
            <label class="flex shrink-0 items-center gap-2 text-xs">
              <span>{m.showThisSession()}</span>
              <input
                type="checkbox"
                checked={display.room === room}
                disabled={!canTakeOver(display) || Boolean(busyDisplay)}
                aria-label={`${m.showThisSession()}: ${display.name}`}
                onchange={() => void toggle(display)}
                class="h-4 w-4 accent-brand-700"
              />
            </label>
          </li>
        {/each}
      </ul>
    {:else if !loading && !error}
      <p class="text-sm text-neutral-500 dark:text-neutral-400">
        {m.noDisplaysAvailable()}
      </p>
    {/if}
  </div>
</section>
