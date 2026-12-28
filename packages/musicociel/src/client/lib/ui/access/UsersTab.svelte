<script lang="ts">
  import Menu from "#lib/ui/Menu.svelte";
  import { confirmAction } from "#lib/confirm.svelte";
  import QRCode from "qrcode";
  import { onMount } from "svelte";
  import { loadApiConfig } from "../../api.js";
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
    email?: string;
    emailVerified?: boolean;
    localUsername?: string;
    hasPassword?: boolean;
    disabled?: boolean;
    identities: Array<{ provider: string; subject: string; username?: string }>;
    grants: Array<{ scope: string; roles: string[] }>;
  }

  const users = new PagedList<UserRow>("/api/auth/users");
  let addOpen = $state(false);
  let expandedUser = $state<string | undefined>(undefined);
  let username = $state("");
  let displayName = $state("");
  let email = $state("");
  let password = $state("");
  let error = $state("");
  let mailEnabled = $state(false);
  let linkOpen = $state(false);
  let linkUrl = $state("");
  let linkQr = $state("");
  let linkError = $state("");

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

  async function setDisabled(user: UserRow) {
    const confirmed = await confirmAction({
      title: user.name,
      message: m.confirmToggleUser({ name: user.name }),
      confirmLabel: user.disabled ? m.enableUser() : m.disableUser(),
    });
    if (!confirmed) return;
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
    const confirmed = await confirmAction({
      title: user.name,
      message: m.confirmDeleteUser({ name: user.name }),
      confirmLabel: m.delete(),
    });
    if (!confirmed) return;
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

  async function createPasswordLink(user: UserRow) {
    error = "";
    linkError = "";
    linkUrl = "";
    linkQr = "";
    const response = await fetch(
      `/api/auth/users/${encodeURIComponent(user.id)}/reset-link`,
      { method: "POST" },
    );
    if (!response.ok) {
      linkError = "link_failed";
      linkOpen = true;
      return;
    }
    const data = (await response.json()) as { url: string };
    linkUrl = new URL(data.url, window.location.origin).href;
    try {
      linkQr = await QRCode.toDataURL(linkUrl, { width: 200, margin: 1 });
    } catch {
      linkQr = "";
    }
    linkOpen = true;
  }

  async function copyPasswordLink() {
    if (linkUrl && navigator.clipboard) {
      await navigator.clipboard.writeText(linkUrl);
    }
  }

  async function sendResetEmail(user: UserRow) {
    const response = await fetch(
      `/api/auth/users/${encodeURIComponent(user.id)}/reset-email`,
      { method: "POST" },
    );
    if (!response.ok) {
      error = "reset_email_failed";
      return;
    }
    error = "";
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
      {error === "create_failed"
        ? m.userCreateFailed()
        : error === "delete_failed"
          ? m.userDeleteFailed()
          : error === "reset_email_failed"
            ? m.resetEmailFailed()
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
                {#if user.hasPassword === false}
                  <Badge>{m.noPasswordYet()}</Badge>
                {/if}
              {/if}
              {#if user.email}
                <Badge>
                  {user.emailVerified
                    ? m.emailVerified()
                    : m.emailNotVerified()}
                </Badge>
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
          <div class="flex flex-wrap items-center gap-2">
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
            <Menu
              label={m.userActions()}
              class="min-h-9 min-w-9 cursor-pointer rounded-lg border border-neutral-200 px-3 py-1.5 text-center dark:border-neutral-700"
              panelClass="right-0 min-w-52 gap-1 p-2"
            >
              {#snippet trigger()}
                <span aria-hidden="true">⋯</span>
              {/snippet}
              {#if user.localUsername}
                <button
                  class="rounded px-2 py-1.5 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  onclick={() => void createPasswordLink(user)}
                >
                  {user.hasPassword === false
                    ? m.copySetPasswordLink()
                    : m.copyResetLink()}
                </button>
              {/if}
              {#if user.email && !user.emailVerified}
                <span class="px-2 py-1.5 text-sm text-neutral-500">
                  {m.emailNotVerified()}
                </span>
              {:else if user.email && user.emailVerified && mailEnabled}
                <button
                  class="rounded px-2 py-1.5 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  onclick={() => void sendResetEmail(user)}
                >
                  {m.sendPasswordResetEmail()}
                </button>
              {/if}
            </Menu>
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

<Drawer
  open={linkOpen}
  title={m.passwordLinkTitle()}
  onClose={() => (linkOpen = false)}
>
  <div class="grid justify-items-center gap-3 p-4">
    {#if linkError}
      <p class="text-sm text-red-700 dark:text-red-300" role="alert">
        {m.passwordLinkFailed()}
      </p>
    {:else}
      {#if linkQr}
        <img src={linkQr} alt={m.passwordLinkQrAlt()} class="h-44 w-44" />
      {/if}
      <code class="max-w-full break-all text-xs">{linkUrl}</code>
      <Button size="sm" variant="secondary" onclick={copyPasswordLink}>
        {m.copyPasswordLink()}
      </Button>
    {/if}
  </div>
</Drawer>
