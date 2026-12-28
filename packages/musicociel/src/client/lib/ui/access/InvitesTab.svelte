<script lang="ts">
  import { confirmAction } from "#lib/confirm.svelte";
  import QRCode from "qrcode";
  import { onMount } from "svelte";
  import type { DirectoryEntry } from "@musicociel/auth";
  import { appBaseUrl, appLink } from "#lib/api";
  import { formatDateTime } from "../../format-date.js";
  import * as m from "../../paraglide/messages.js";
  import { PagedList } from "../../paged-list.svelte.js";
  import { resolveSubjects } from "../../subjects.svelte.js";
  import Badge from "../Badge.svelte";
  import Button from "../Button.svelte";
  import Drawer from "../Drawer.svelte";
  import PagedListView from "../PagedList.svelte";
  import SubjectChip from "../SubjectChip.svelte";
  import SubjectPicker from "../SubjectPicker.svelte";

  interface InviteRow {
    id: string;
    label: string;
    groups: string[];
    allowLocalSignup: boolean;
    expires?: string;
    uses: number;
    maxUses?: number;
    disabled: boolean;
  }

  const invites = new PagedList<InviteRow>("/api/auth/invites");
  let groupEntries = $state<Map<string, DirectoryEntry>>(new Map());
  let drawerOpen = $state(false);
  let label = $state("");
  let selectedGroups = $state<DirectoryEntry[]>([]);
  let allowLocalSignup = $state(true);
  let expiresInMinutes = $state(7 * 24 * 60);
  let inviteUrl = $state("");
  let inviteQr = $state("");
  let error = $state("");

  $effect(() => {
    const subjects = invites.items.flatMap((invite) =>
      invite.groups.map((id) => `group:${id}`),
    );
    void resolveSubjects(subjects).then((entries) => (groupEntries = entries));
  });

  async function createInvite(event: Event) {
    event.preventDefault();
    error = "";
    const response = await fetch("/api/auth/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: label.trim() || m.defaultInviteLabel(),
        groups: selectedGroups.map((entry) =>
          entry.subject.slice("group:".length),
        ),
        allowLocalSignup,
        expiresInMinutes,
      }),
    });
    if (!response.ok) {
      error = "create_failed";
      return;
    }
    const data = (await response.json()) as { invite: { secret: string } };
    const base = appBaseUrl();
    inviteUrl = appLink(base, "/join", { i: data.invite.secret });
    try {
      inviteQr = await QRCode.toDataURL(inviteUrl, { width: 200, margin: 1 });
    } catch {
      inviteQr = "";
    }
    await invites.reload();
  }

  async function revoke(invite: InviteRow) {
    const confirmed = await confirmAction({
      title: invite.label,
      message: m.confirmRevokeInvite({ name: invite.label }),
      confirmLabel: m.revoke(),
    });
    if (!confirmed) return;
    const response = await fetch(
      `/api/auth/invites/${encodeURIComponent(invite.id)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      error = "revoke_failed";
      return;
    }
    await invites.reload();
  }

  async function copyInvite() {
    if (navigator.clipboard) await navigator.clipboard.writeText(inviteUrl);
  }

  function inviteStatus(invite: InviteRow): string {
    if (invite.disabled) return m.inviteDisabled();
    if (invite.maxUses !== undefined && invite.uses >= invite.maxUses) {
      return m.inviteUsedUp();
    }
    return m.inviteActive();
  }

  function inviteGroupEntry(groupId: string): DirectoryEntry {
    const subject = `group:${groupId}`;
    return (
      groupEntries.get(subject) ?? {
        subject,
        kind: "group",
        name: m.unknownSubject(),
      }
    );
  }

  onMount(() => void invites.reload());
</script>

<section
  class="grid min-w-0 gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h2 class="text-base font-semibold">{m.accessInvitesTitle()}</h2>
    <Button variant="primary" onclick={() => (drawerOpen = true)}>
      {m.newInvite()}
    </Button>
  </div>
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {error === "revoke_failed"
        ? m.inviteRevokeFailed()
        : m.inviteCreateFailed()}
    </p>
  {/if}
  <PagedListView
    list={invites}
    placeholder={m.searchInvites()}
    emptyText={m.noInvites()}
    key={(invite) => invite.id}
  >
    {#snippet row(invite: InviteRow)}
      <article
        class="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
      >
        <div class="grid min-w-0 gap-1">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <span class="truncate font-medium">{invite.label}</span>
            <Badge>{inviteStatus(invite)}</Badge>
          </div>
          <span class="text-xs text-neutral-500">
            {m.inviteUses({ uses: invite.uses })}
            {#if invite.expires}
              · {m.expiresOn({
                date: formatDateTime(invite.expires),
              })}
            {/if}
          </span>
          <div class="flex min-w-0 flex-wrap gap-1.5">
            {#each invite.groups as groupId (groupId)}
              <SubjectChip entry={inviteGroupEntry(groupId)} />
            {/each}
          </div>
        </div>
        <Button size="sm" variant="danger" onclick={() => void revoke(invite)}>
          {m.revoke()}
        </Button>
      </article>
    {/snippet}
  </PagedListView>
</section>

<Drawer
  open={drawerOpen}
  title={m.newInvite()}
  onClose={() => (drawerOpen = false)}
>
  <form class="grid gap-4 p-4" onsubmit={createInvite}>
    {#if inviteUrl}
      <div
        class="grid justify-items-center gap-3 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800"
      >
        {#if inviteQr}
          <img src={inviteQr} alt={m.inviteQrAlt()} class="h-44 w-44" />
        {/if}
        <code class="break-all text-xs">{inviteUrl}</code>
        <Button size="sm" variant="secondary" onclick={copyInvite}>
          {m.copyInviteLink()}
        </Button>
      </div>
    {/if}
    <label class="grid gap-1 text-sm">
      <span>{m.inviteLabel()}</span>
      <input
        bind:value={label}
        class="min-h-10 rounded-lg border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-950"
      />
    </label>
    <label class="grid gap-1 text-sm">
      <span>{m.inviteGroups()}</span>
      <SubjectPicker
        kinds={["group"]}
        exclude={selectedGroups.map((entry) => entry.subject)}
        placeholder={m.findGroups()}
        onPick={(entry) => (selectedGroups = [...selectedGroups, entry])}
      />
    </label>
    <div class="flex flex-wrap gap-2">
      {#each selectedGroups as entry (entry.subject)}
        <SubjectChip
          {entry}
          onRemove={() =>
            (selectedGroups = selectedGroups.filter(
              (group) => group.subject !== entry.subject,
            ))}
        />
      {/each}
    </div>
    <label class="flex items-center gap-2 text-sm">
      <input type="checkbox" bind:checked={allowLocalSignup} />
      <span>{m.allowLocalAccountCreation()}</span>
    </label>
    <label class="grid gap-1 text-sm">
      <span>{m.inviteExpiry()}</span>
      <select
        bind:value={expiresInMinutes}
        class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
      >
        <option value={24 * 60}>{m.oneDay()}</option>
        <option value={7 * 24 * 60}>{m.sevenDays()}</option>
        <option value={30 * 24 * 60}>{m.thirtyDays()}</option>
      </select>
    </label>
    <div class="flex justify-end gap-2">
      <Button
        size="sm"
        variant="secondary"
        onclick={() => (drawerOpen = false)}
      >
        {m.cancel()}
      </Button>
      <Button type="submit" variant="primary">{m.createInvite()}</Button>
    </div>
  </form>
</Drawer>
