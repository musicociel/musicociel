<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { loadApiConfig } from "#lib/api";
  import * as m from "#lib/paraglide/messages.js";
  import UserCard from "#lib/ui/access/UserCard.svelte";
  import type { UserRow } from "#lib/ui/access/user-row";
  import SubjectAccess from "#lib/ui/SubjectAccess.svelte";

  const id = $derived(page.params.id ?? "");
  let user = $state<UserRow>();
  let mailEnabled = $state(false);
  let loading = $state(true);

  async function load(userId: string) {
    try {
      mailEnabled = (await loadApiConfig()).mail;
      const response = await fetch(
        `/api/auth/users/${encodeURIComponent(userId)}`,
      );
      user = response.ok ? ((await response.json()) as UserRow) : undefined;
    } catch {
      user = undefined;
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void load(id);
  });
</script>

<svelte:head>
  <title>{user?.name ?? m.access()} · {m.appName()}</title>
</svelte:head>

<div class="mx-auto grid max-w-4xl gap-4 p-4 pb-16">
  <a class="text-sm underline" href={resolve("/devices")}>
    {m.accessUsersTitle()}
  </a>
  {#if loading}
    <p class="text-sm text-neutral-500">{m.loading()}</p>
  {:else if !user}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {m.listLoadFailed()}
    </p>
  {:else}
    <UserCard
      {user}
      {mailEnabled}
      onChanged={() => load(id)}
      onDeleted={() => goto(resolve("/devices"), { replaceState: true })}
    />
    <SubjectAccess subject={`user:${user.id}`} />
  {/if}
</div>
