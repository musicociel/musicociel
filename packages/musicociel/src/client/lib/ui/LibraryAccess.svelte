<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import AccessLinks from "./AccessLinks.svelte";

  interface GrantInfo {
    device: { id: string; name: string };
    rights: string[];
    links: string[];
  }

  interface Props {
    scope: string;
    rights: string[];
    deviceId: string;
    serverBaseUrl: string;
    canManage: boolean;
    active?: boolean;
  }

  let {
    scope,
    rights,
    deviceId,
    serverBaseUrl,
    canManage,
    active = true,
  }: Props = $props();
  let grants = $state<GrantInfo[]>([]);
  let loading = $state(false);
  let error = $state("");

  async function loadGrants(requestScope: string) {
    if (!canManage) return;
    loading = true;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/grants?scope=${encodeURIComponent(requestScope)}`,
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

  function rightLabel(right: string): string {
    if (right === "view") return m.rightView();
    if (right === "edit") return m.rightEdit();
    return right;
  }

  $effect(() => {
    if (active && canManage) void loadGrants(scope);
  });
</script>

<div class="grid min-w-0 gap-5">
  <AccessLinks
    {scope}
    {rights}
    {deviceId}
    {serverBaseUrl}
    {canManage}
    {active}
  />
  <section class="grid min-w-0 gap-2">
    <h3 class="text-sm font-semibold">{m.libraryGrants()}</h3>
    {#if error}
      <p role="alert" class="text-sm text-red-700 dark:text-red-300">{error}</p>
    {:else if loading}
      <p role="status" class="text-sm text-neutral-500">{m.loading()}</p>
    {:else if grants.length}
      <ul class="grid gap-2">
        {#each grants as grant (grant.device.id)}
          <li
            class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
          >
            <span class="min-w-0 break-words text-sm font-medium">
              {grant.device.name}
            </span>
            <span class="flex flex-wrap gap-1">
              {#each grant.rights as right (right)}
                <span
                  class="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                >
                  {rightLabel(right)}
                </span>
              {/each}
            </span>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="text-sm text-neutral-500">{m.noLibraryGrants()}</p>
    {/if}
  </section>
</div>
