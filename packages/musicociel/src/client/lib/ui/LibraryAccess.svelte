<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import { LIBRARY_RIGHTS } from "../../../protocol/rights.js";
  import { rightLabel } from "../rights-labels.js";
  import { diffRights } from "../access-links.js";
  import AccessLinks from "./AccessLinks.svelte";
  import RightsPicker from "./RightsPicker.svelte";
  import StatusOverlay from "./StatusOverlay.svelte";

  interface GrantInfo {
    device: { id: string; name: string };
    rights: string[];
    links: string[];
    protected: boolean;
  }

  interface Props {
    scope: string;
    rights: string[];
    deviceId: string;
    canManage: boolean;
  }

  let { scope, rights, deviceId, canManage }: Props = $props();
  let grants = $state<GrantInfo[]>([]);
  let loading = $state(false);
  let busyDevice = $state("");
  let error = $state("");
  let status = $state("");

  async function loadGrants() {
    if (!canManage) return;
    loading = true;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/grants?scope=${encodeURIComponent(scope)}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Could not load library grants");
      grants = (await response.json()) as GrantInfo[];
    } catch {
      error = m.error();
    } finally {
      loading = false;
    }
  }

  async function updateGrant(grant: GrantInfo, nextRights: string[]) {
    if (busyDevice || loading) return;
    const changes = diffRights(grant.rights, nextRights);
    if (!changes.add.length && !changes.remove.length) return;
    busyDevice = grant.device.id;
    error = "";
    status = "";
    try {
      const response = await fetch(
        `/api/auth/devices/${encodeURIComponent(grant.device.id)}/grants`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope,
            ...changes,
          }),
        },
      );
      if (!response.ok) throw new Error("Could not update library rights");
      status = m.accessUpdated();
      await loadGrants();
    } catch {
      error = m.error();
    } finally {
      busyDevice = "";
    }
  }

  $effect(() => {
    if (canManage) void loadGrants();
  });
</script>

<div class="grid min-w-0 gap-4">
  <section class="relative grid min-w-0 gap-2">
    <h3 class="text-sm font-semibold">{m.libraryGrants()}</h3>
    <StatusOverlay {loading} {status} {error} />
    {#if grants.length}
      <ul class="grid gap-2">
        {#each grants as grant (grant.device.id)}
          <li
            class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
          >
            <span class="min-w-0 break-words text-sm font-medium">
              {grant.device.name}
            </span>
            {#if canManage}
              <RightsPicker
                {scope}
                available={rights}
                value={grant.rights}
                disabled={Boolean(busyDevice)}
                disabledRights={LIBRARY_RIGHTS.filter(
                  (right) =>
                    !rights.includes(right) ||
                    (grant.device.id === deviceId && right === "admin") ||
                    (grant.protected &&
                      right === "admin" &&
                      grant.rights.includes(right)),
                )}
                onchange={(nextRights) => void updateGrant(grant, nextRights)}
              />
            {:else}
              <span class="flex flex-wrap gap-1">
                {#each grant.rights as right (right)}
                  <span
                    class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                  >
                    {rightLabel(right, scope)}
                  </span>
                {/each}
              </span>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="text-sm text-neutral-500">{m.noLibraryGrants()}</p>
    {/if}
  </section>
  {#if rights.includes("admin")}
    <section class="grid gap-2">
      <h3 class="text-sm font-semibold">{m.links()}</h3>
      <AccessLinks {scope} active={canManage} />
    </section>
  {/if}
</div>
