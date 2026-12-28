<script lang="ts">
  import { page } from "$app/state";
  import {
    getLibraries,
    hasLibraryRight,
    loadApiConfig,
    type ApiConfig,
    type LibraryHead,
  } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";
  import LibraryAccess from "#lib/ui/LibraryAccess.svelte";

  const name = $derived(page.params.library ?? "");
  let config = $state<ApiConfig>();
  let library = $state<LibraryHead>();
  let loading = $state(true);

  async function load(libraryName: string) {
    loading = true;
    try {
      config = await loadApiConfig();
      library = (await getLibraries()).find(
        (item) => item.name === libraryName,
      );
    } catch {
      library = undefined;
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void load(name);
  });

  const canManage = $derived(
    Boolean(
      library?.rights?.admin ||
      hasLibraryRight(config?.rights.libraries, name, "admin") ||
      (config?.features.account &&
        (config.superuser || config.rights.server.includes("admin"))),
    ),
  );
</script>

<svelte:head>
  <title>{m.libraryAccess({ name })} · {m.appName()}</title>
</svelte:head>

<div class="mx-auto w-full max-w-2xl p-4 pb-16">
  {#if loading}
    <p class="text-sm text-neutral-500">{m.loading()}</p>
  {:else if !library}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {m.listLoadFailed()}
    </p>
  {:else}
    {#key name}
      <LibraryAccess scope={`library:${name}`} {canManage} />
    {/key}
  {/if}
</div>
