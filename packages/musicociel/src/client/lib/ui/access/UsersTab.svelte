<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "../../paraglide/messages.js";
  import { PagedList } from "../../paged-list.svelte.js";
  import Badge from "../Badge.svelte";
  import Button from "../Button.svelte";
  import Drawer from "../Drawer.svelte";
  import PagedListView from "../PagedList.svelte";
  import SubjectAccess from "../SubjectAccess.svelte";

  interface UserRow {
    id: string;
    name: string;
    localUsername?: string;
    disabled?: boolean;
    identities: Array<{ provider: string; subject: string; username?: string }>;
    grants: Array<{ scope: string; roles: string[] }>;
  }

  const users = new PagedList<UserRow>("/api/auth/users");
  let addOpen = $state(false);
  let expandedUser = $state<string | undefined>(undefined);
  let username = $state("");
  let displayName = $state("");
  let password = $state("");
  let error = $state("");

  async function createUser(event: Event) {
    event.preventDefault();
    error = "";
    const response = await fetch("/api/auth/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: username.trim(),
        name: displayName.trim() || username.trim(),
        password,
      }),
    });
    if (!response.ok) {
      error = "create_failed";
      return;
    }
    username = "";
    displayName = "";
    password = "";
    addOpen = false;
    await users.reload();
  }

  async function setDisabled(user: UserRow) {
    if (!window.confirm(m.confirmToggleUser({ name: user.name }))) return;
    const response = await fetch(
      `/api/auth/users/${encodeURIComponent(user.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disabled: !user.disabled }),
      },
    );
    if (!response.ok) {
      error = "update_failed";
      return;
    }
    await users.reload();
  }

  async function deleteUser(user: UserRow) {
    if (!window.confirm(m.confirmDeleteUser({ name: user.name }))) return;
    const response = await fetch(
      `/api/auth/users/${encodeURIComponent(user.id)}`,
      {
        method: "DELETE",
      },
    );
    if (!response.ok) {
      error = "delete_failed";
      return;
    }
    await users.reload();
  }

  onMount(() => void users.reload());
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
      {error === "create_failed"
        ? m.userCreateFailed()
        : error === "delete_failed"
          ? m.userDeleteFailed()
          : m.userUpdateFailed()}
    </p>
  {/if}

  <PagedListView
    list={users}
    placeholder={m.searchUsers()}
    emptyText={m.noUsers()}
    key={(user) => user.id}
  >
    {#snippet row(user: UserRow)}
      <article
        class="grid min-w-0 gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
      >
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div class="grid min-w-0 gap-1">
            <div class="flex min-w-0 flex-wrap items-center gap-1.5">
              <span class="truncate font-medium">{user.name}</span>
              {#if user.localUsername}
                <Badge>{m.localSignIn({ username: user.localUsername })}</Badge>
              {/if}
              {#each user.identities as identity (`${identity.provider}:${identity.subject}`)}
                <Badge>
                  {m.providerSignIn({ provider: identity.provider })}
                </Badge>
              {/each}
              {#if user.grants.some((grant) => grant.scope === "server" && grant.roles.includes("admin"))}
                <Badge>{m.adminBadge()}</Badge>
              {/if}
              {#if user.disabled}
                <Badge>{m.disabledBadge()}</Badge>
              {/if}
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onclick={() =>
                (expandedUser = expandedUser === user.id ? undefined : user.id)}
            >
              {m.access()}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onclick={() => void setDisabled(user)}
            >
              {user.disabled ? m.enable() : m.disable()}
            </Button>
            <Button
              size="sm"
              variant="danger"
              onclick={() => void deleteUser(user)}
            >
              {m.delete()}
            </Button>
          </div>
        </div>
        {#if expandedUser === user.id}
          <SubjectAccess subject={`user:${user.id}`} />
        {/if}
      </article>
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
      <span>{m.passwordMinimum()}</span>
      <input
        required
        type="password"
        minlength="8"
        autocomplete="new-password"
        bind:value={password}
        class="min-h-10 rounded-lg border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
    <div class="flex justify-end gap-2">
      <Button size="sm" variant="secondary" onclick={() => (addOpen = false)}>
        {m.cancel()}
      </Button>
      <Button type="submit" variant="primary">{m.addUser()}</Button>
    </div>
  </form>
</Drawer>
