<script lang="ts">
  import type { Snippet } from "svelte";
  import QRCode from "qrcode";
  import { confirmAction } from "#lib/confirm.svelte";
  import * as m from "../../paraglide/messages.js";
  import Badge from "../Badge.svelte";
  import Button from "../Button.svelte";
  import Drawer from "../Drawer.svelte";
  import Menu from "../Menu.svelte";
  import type { UserRow } from "./user-row.js";

  interface Props {
    user: UserRow;
    mailEnabled: boolean;
    onChanged: () => unknown;
    onDeleted?: () => unknown;
    actions?: Snippet;
  }

  let {
    user,
    mailEnabled,
    onChanged,
    onDeleted = onChanged,
    actions,
  }: Props = $props();

  let error = $state("");
  let linkOpen = $state(false);
  let linkUrl = $state("");
  let linkQr = $state("");
  let linkError = $state("");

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
    await onChanged();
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
    await onDeleted();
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
</script>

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
            {user.emailVerified ? m.emailVerified() : m.emailNotVerified()}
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
      {@render actions?.()}
      <Button
        size="sm"
        variant="secondary"
        onclick={() => void setDisabled(user)}
      >
        {user.disabled ? m.enable() : m.disable()}
      </Button>
      <Button size="sm" variant="danger" onclick={() => void deleteUser(user)}>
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
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {error === "delete_failed"
        ? m.userDeleteFailed()
        : error === "reset_email_failed"
          ? m.resetEmailFailed()
          : m.userUpdateFailed()}
    </p>
  {/if}
</article>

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
