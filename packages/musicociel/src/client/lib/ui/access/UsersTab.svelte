<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import UserCard from "./UserCard.svelte";
  import type { UserRow } from "./user-row.js";
  import { loadApiConfig } from "../../api.js";
  import * as m from "../../paraglide/messages.js";
  import { PagedList } from "../../paged-list.svelte.js";
  import Button from "../Button.svelte";
  import Drawer from "../Drawer.svelte";
  import PagedListView from "../PagedList.svelte";

  const users = new PagedList<UserRow>("/api/auth/users");
  let addOpen = $state(false);
  let username = $state("");
  let displayName = $state("");
  let email = $state("");
  let password = $state("");
  let error = $state("");
  let mailEnabled = $state(false);

  async function createUser(event: Event) {
    event.preventDefault();
    error = "";
    const body: Record<string, string> = {
      username: username.trim(),
      name: displayName.trim() || username.trim(),
    };
    if (email.trim()) body.email = email.trim();
    if (password) body.password = password;
    const response = await fetch("/api/auth/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      error = "create_failed";
      return;
    }
    username = "";
    displayName = "";
    email = "";
    password = "";
    addOpen = false;
    await users.reload();
  }

  onMount(() => {
    void users.reload();
    void loadApiConfig()
      .then((config) => (mailEnabled = config.mail))
      .catch(() => (mailEnabled = false));
  });
</script>

<section
  class="grid min-w-0 gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h2 class="text-base font-semibold">{m.accessUsersTitle()}</h2>
    <Button variant="primary" onclick={() => (addOpen = true)}>
      {m.addUser()}
    </Button>
  </div>
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {m.userCreateFailed()}
    </p>
  {/if}

  <PagedListView
    list={users}
    placeholder={m.searchUsers()}
    emptyText={m.noUsers()}
    key={(user) => user.id}
  >
    {#snippet row(user: UserRow)}
      <UserCard {user} {mailEnabled} onChanged={() => users.reload()}>
        {#snippet actions()}
          <Button
            size="sm"
            variant="secondary"
            onclick={() =>
              void goto(resolve("/devices/users/[id]", { id: user.id }))}
          >
            {m.access()}
          </Button>
        {/snippet}
      </UserCard>
    {/snippet}
  </PagedListView>
</section>

<Drawer
  open={addOpen}
  title={m.addUserTitle()}
  onClose={() => (addOpen = false)}
>
  <form class="grid gap-3 p-4" onsubmit={createUser}>
    <label class="grid gap-1 text-sm">
      <span>{m.username()}</span>
      <input
        required
        autocomplete="username"
        bind:value={username}
        class="min-h-10 rounded-lg border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
    <label class="grid gap-1 text-sm">
      <span>{m.displayName()}</span>
      <input
        bind:value={displayName}
        class="min-h-10 rounded-lg border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
    <label class="grid gap-1 text-sm">
      <span>{m.emailAddress()}</span>
      <input
        type="email"
        autocomplete="email"
        bind:value={email}
        class="min-h-10 rounded-lg border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
    <label class="grid gap-1 text-sm">
      <span>{m.passwordOptional()}</span>
      <input
        type="password"
        minlength="8"
        autocomplete="new-password"
        bind:value={password}
        class="min-h-10 rounded-lg border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-950"
      />
      <span class="text-xs text-neutral-500">{m.passwordOptionalHint()}</span>
    </label>
    <div class="flex justify-end gap-2">
      <Button size="sm" variant="secondary" onclick={() => (addOpen = false)}>
        {m.cancel()}
      </Button>
      <Button type="submit" variant="primary">{m.addUser()}</Button>
    </div>
  </form>
</Drawer>
