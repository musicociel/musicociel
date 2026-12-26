<script lang="ts">
  import QRCode from "qrcode";
  import { onMount } from "svelte";
  import { loadApiConfig, type ApiConfig } from "#lib/api";
  import { loadScopeOptions, type ScopeOption } from "../access-scopes.js";
  import Badge from "./Badge.svelte";
  import Button from "./Button.svelte";
  import GrantsEditor from "./GrantsEditor.svelte";
  import SegmentedControl from "./SegmentedControl.svelte";

  interface UserRow {
    id: string;
    name: string;
    localUsername?: string;
    disabled?: boolean;
    identities: Array<{ provider: string; subject: string; username?: string }>;
  }

  interface GroupRow {
    id: string;
    name: string;
    members: string[];
  }

  interface InviteRow {
    id: string;
    label?: string;
    allowLocalSignup?: boolean;
    groups?: string[];
    expiresAt: string;
  }

  interface ClientRow {
    id: string;
    code: string;
    label: string;
    kind?: "display" | "tablet";
    lastSeen?: string;
  }

  type ClientListRow = ClientRow | { client: ClientRow };

  interface DisplayGroupRow {
    id: string;
    name: string;
    displayClientIds: string[];
    castRoom?: string;
  }

  let section = $state<"users" | "groups" | "invites" | "devices">("users");
  let config = $state<ApiConfig | undefined>(undefined);
  let scopeOptions = $state<ScopeOption[]>([]);
  let loading = $state(true);
  let error = $state("");

  // People & Groups data
  let users = $state<UserRow[]>([]);
  let groups = $state<GroupRow[]>([]);
  let invites = $state<InviteRow[]>([]);
  let expandedSubject = $state<string | undefined>(undefined);
  let subjectGrants = $state<Record<string, Record<string, string[]>>>({});

  // Create user form
  let newUsername = $state("");
  let newDisplayName = $state("");
  let newPassword = $state("");

  // Create group form
  let newGroupName = $state("");
  let groupMemberInput = $state<Record<string, string>>({});

  // Create invite form
  let inviteLabel = $state("");
  let inviteAllowSignup = $state(true);
  let inviteGroupId = $state("");
  let inviteUrl = $state("");
  let inviteQr = $state("");

  // Devices data
  let displayGroups = $state<DisplayGroupRow[]>([]);
  let clients = $state<ClientRow[]>([]);
  let newDgName = $state("");
  let dgCastSubject = $state<Record<string, string>>({});
  let pairLabel = $state("");
  let pairKind = $state<"display" | "tablet">("display");
  let pairUrl = $state("");
  let pairQr = $state("");

  async function renderQr(url: string): Promise<string> {
    try {
      return await QRCode.toDataURL(url, { width: 200, margin: 1 });
    } catch {
      return "";
    }
  }

  async function refresh() {
    loading = true;
    error = "";
    try {
      config = await loadApiConfig();
      if (!config.isAdmin) {
        loading = false;
        return;
      }
      scopeOptions = await loadScopeOptions(config);
      const [uRes, gRes, iRes, cRes, dgRes] = await Promise.all([
        fetch("/api/auth/users", { cache: "no-store" }),
        fetch("/api/auth/groups", { cache: "no-store" }),
        fetch("/api/auth/invites", { cache: "no-store" }),
        fetch("/api/auth/clients", { cache: "no-store" }),
        fetch("/api/display-groups", { cache: "no-store" }),
      ]);
      if (uRes.ok) {
        const data = (await uRes.json()) as UserRow[] | { users?: UserRow[] };
        users = Array.isArray(data) ? data : (data.users ?? []);
      }
      if (gRes.ok) {
        const data = (await gRes.json()) as
          GroupRow[] | { groups?: GroupRow[] };
        groups = Array.isArray(data) ? data : (data.groups ?? []);
      }
      if (iRes.ok) {
        const data = (await iRes.json()) as
          InviteRow[] | { invites?: InviteRow[] };
        invites = Array.isArray(data) ? data : (data.invites ?? []);
      }
      if (cRes.ok) {
        const data = (await cRes.json()) as
          ClientListRow[] | { clients?: ClientListRow[] };
        const rows = Array.isArray(data) ? data : (data.clients ?? []);
        clients = rows.map((row) => ("client" in row ? row.client : row));
      }
      if (dgRes.ok) {
        const data = (await dgRes.json()) as
          DisplayGroupRow[] | { displayGroups?: DisplayGroupRow[] };
        displayGroups = Array.isArray(data) ? data : (data.displayGroups ?? []);
      }
    } catch {
      error = "Could not load access management data.";
    } finally {
      loading = false;
    }
  }

  async function toggleExpand(subject: string) {
    if (expandedSubject === subject) {
      expandedSubject = undefined;
      return;
    }
    expandedSubject = subject;
    const res = await fetch(
      `/api/auth/grants?subject=${encodeURIComponent(subject)}`,
      { cache: "no-store" },
    );
    if (res.ok) {
      const data = (await res.json()) as {
        grants: Array<{ scope: string; roles: string[] }>;
      };
      const map: Record<string, string[]> = {};
      for (const g of data.grants ?? []) map[g.scope] = g.roles;
      subjectGrants = { ...subjectGrants, [subject]: map };
    }
  }

  async function saveSubjectRoles(
    subject: string,
    scope: string,
    roles: string[],
  ) {
    error = "";
    const res = await fetch("/api/auth/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, scope, roles }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      error = data.error || "Could not update roles.";
      return;
    }
    await toggleExpand(subject);
    await toggleExpand(subject);
  }

  async function createUser(event: Event) {
    event.preventDefault();
    error = "";
    const res = await fetch("/api/auth/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: newUsername.trim(),
        name: newDisplayName.trim() || newUsername.trim(),
        password: newPassword,
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      error = data.error || "Could not create user.";
      return;
    }
    newUsername = "";
    newDisplayName = "";
    newPassword = "";
    await refresh();
  }

  async function toggleUserDisabled(user: UserRow) {
    error = "";
    const res = await fetch(`/api/auth/users/${encodeURIComponent(user.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ disabled: !user.disabled }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      error = data.error || "Cannot disable the last admin user.";
      return;
    }
    await refresh();
  }

  async function deleteUser(user: UserRow) {
    error = "";
    const res = await fetch(`/api/auth/users/${encodeURIComponent(user.id)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      error = data.error || "Cannot delete the last admin user.";
      return;
    }
    await refresh();
  }

  async function createGroup(event: Event) {
    event.preventDefault();
    error = "";
    const res = await fetch("/api/auth/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newGroupName.trim() }),
    });
    if (!res.ok) {
      error = "Could not create group.";
      return;
    }
    newGroupName = "";
    await refresh();
  }

  async function addGroupMember(group: GroupRow) {
    const member = (groupMemberInput[group.id] ?? "").trim();
    if (!member) return;
    const res = await fetch(
      `/api/auth/groups/${encodeURIComponent(group.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ addMembers: [member] }),
      },
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      error = data.error || "Could not add member.";
      return;
    }
    groupMemberInput = { ...groupMemberInput, [group.id]: "" };
    await refresh();
  }

  async function removeGroupMember(group: GroupRow, member: string) {
    const res = await fetch(
      `/api/auth/groups/${encodeURIComponent(group.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ removeMembers: [member] }),
      },
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      error = data.error || "Could not remove member.";
      return;
    }
    await refresh();
  }

  async function deleteGroup(id: string) {
    await fetch(`/api/auth/groups/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await refresh();
  }

  async function createInvite(event: Event) {
    event.preventDefault();
    error = "";
    const res = await fetch("/api/auth/invites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: inviteLabel.trim() || "Account invite",
        allowLocalSignup: inviteAllowSignup,
        groups: inviteGroupId ? [inviteGroupId] : [],
        expiresInMinutes: 60 * 24 * 7,
      }),
    });
    if (!res.ok) {
      error = "Could not create invite.";
      return;
    }
    const data = (await res.json()) as { invite: { secret: string } };
    inviteLabel = "";
    inviteUrl = `${window.location.origin}/join#i=${encodeURIComponent(data.invite.secret)}`;
    inviteQr = await renderQr(inviteUrl);
    await refresh();
  }

  async function deleteInvite(id: string) {
    await fetch(`/api/auth/invites/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await refresh();
  }

  async function createDisplayGroup(event: Event) {
    event.preventDefault();
    error = "";
    const res = await fetch("/api/display-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newDgName.trim() }),
    });
    if (!res.ok) {
      error = "Could not create display group.";
      return;
    }
    newDgName = "";
    await refresh();
  }

  async function toggleDisplayInGroup(dg: DisplayGroupRow, clientId: string) {
    const has = dg.displayClientIds.includes(clientId);
    const next = has
      ? dg.displayClientIds.filter((id) => id !== clientId)
      : [...dg.displayClientIds, clientId];
    await fetch(`/api/display-groups/${encodeURIComponent(dg.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayClientIds: next }),
    });
    await refresh();
  }

  async function grantDisplayGroupCast(dg: DisplayGroupRow) {
    const subject = (dgCastSubject[dg.id] ?? "").trim();
    if (!subject) return;
    await saveSubjectRoles(subject, `displayGroup:${dg.id}`, ["cast"]);
    dgCastSubject = { ...dgCastSubject, [dg.id]: "" };
  }

  async function deleteDisplayGroup(id: string) {
    await fetch(`/api/display-groups/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await refresh();
  }

  async function createPairing(reconnectClientId?: string) {
    error = "";
    const res = await fetch("/api/auth/clients/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        reconnectClientId
          ? { reconnectClientId }
          : {
              label:
                pairLabel.trim() ||
                (pairKind === "display" ? "Projector" : "Band Tablet"),
              kind: pairKind,
            },
      ),
    });
    if (!res.ok) {
      error = "Could not create pairing link.";
      return;
    }
    const data = (await res.json()) as { pairing: { secret: string } };
    if (!reconnectClientId) pairLabel = "";
    pairUrl = `${window.location.origin}/join#c=${encodeURIComponent(data.pairing.secret)}`;
    pairQr = await renderQr(pairUrl);
  }

  async function revokeClient(id: string) {
    await fetch(`/api/auth/clients/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await refresh();
  }

  onMount(() => {
    void refresh();
  });
</script>

<div class="mx-auto grid max-w-4xl gap-5 p-4 pb-16">
  {#if loading}
    <p class="text-sm text-neutral-500">Loading access settings…</p>
  {:else if !config?.isAdmin}
    <section
      class="rounded-xl border border-neutral-200 p-6 text-sm dark:border-neutral-700"
    >
      <p>Server admin rights are required to manage People & Devices.</p>
      <a class="mt-2 inline-block underline" href="/login">Sign in</a>
    </section>
  {:else}
    {#if error}
      <p
        class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
        role="alert"
      >
        {error}
      </p>
    {/if}

    <SegmentedControl
      ariaLabel="Access section"
      options={[
        { value: "users", label: "Users" },
        { value: "groups", label: "Groups" },
        { value: "invites", label: "Invites" },
        { value: "devices", label: "Devices" },
      ]}
      value={section}
      onChange={(next) =>
        (section = next as "users" | "groups" | "invites" | "devices")}
    />

    {#if section === "users"}
      <section
        class="grid gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
      >
        <h2 class="text-base font-semibold">Users ({users.length})</h2>
        <form class="flex flex-wrap gap-2" onsubmit={createUser}>
          <input
            type="text"
            placeholder="Username"
            bind:value={newUsername}
            class="min-h-9 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            required
          />
          <input
            type="text"
            placeholder="Display name"
            bind:value={newDisplayName}
            class="min-h-9 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
          <input
            type="password"
            placeholder="Password (min 8 chars)"
            minlength="8"
            bind:value={newPassword}
            class="min-h-9 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            required
          />
          <Button type="submit" size="sm" variant="primary">Add user</Button>
        </form>

        <ul class="grid gap-2">
          {#each users as user (user.id)}
            <li
              class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span class="font-medium">{user.name}</span>
                  {#if user.localUsername}
                    <code class="ml-1.5 text-xs text-neutral-500">
                      local:{user.localUsername}
                    </code>
                  {/if}
                  {#each user.identities as id (`${id.provider}:${id.subject}`)}
                    <Badge>{id.provider}:{id.username || id.subject}</Badge>
                  {/each}
                  {#if user.disabled}
                    <Badge>Disabled</Badge>
                  {/if}
                </div>
                <div class="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    onclick={() => toggleExpand(`user:${user.id}`)}
                  >
                    Roles
                  </Button>
                  <Button size="sm" onclick={() => toggleUserDisabled(user)}>
                    {user.disabled ? "Enable" : "Disable"}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onclick={() => deleteUser(user)}
                  >
                    Delete
                  </Button>
                </div>
              </div>
              {#if expandedSubject === `user:${user.id}`}
                <GrantsEditor
                  subject={`user:${user.id}`}
                  {scopeOptions}
                  grantsByScope={subjectGrants[`user:${user.id}`] ?? {}}
                  onSave={(scope, roles) =>
                    saveSubjectRoles(`user:${user.id}`, scope, roles)}
                />
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {:else if section === "groups"}
      <section
        class="grid gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
      >
        <h2 class="text-base font-semibold">Groups ({groups.length})</h2>
        <form class="flex flex-wrap gap-2" onsubmit={createGroup}>
          <input
            type="text"
            placeholder="Group name (e.g. Worship Team)"
            bind:value={newGroupName}
            class="min-h-9 flex-1 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            required
          />
          <Button type="submit" size="sm" variant="primary">
            Create group
          </Button>
        </form>

        <ul class="grid gap-2">
          {#each groups as group (group.id)}
            <li
              class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span class="font-medium">{group.name}</span>
                  <code class="ml-1.5 text-xs text-neutral-500">
                    group:{group.id}
                  </code>
                </div>
                <div class="flex gap-1.5">
                  <Button
                    size="sm"
                    onclick={() => toggleExpand(`group:${group.id}`)}
                  >
                    Roles
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onclick={() => deleteGroup(group.id)}
                  >
                    Delete
                  </Button>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                {#each group.members as member (member)}
                  <button
                    type="button"
                    class="rounded-full border border-neutral-200 px-2.5 py-0.5 text-xs hover:bg-red-50 dark:border-neutral-700"
                    onclick={() => removeGroupMember(group, member)}
                    title="Remove member"
                  >
                    {member} ×
                  </button>
                {/each}
                <input
                  type="text"
                  placeholder="Add user:<id> or client:<id>"
                  value={groupMemberInput[group.id] ?? ""}
                  oninput={(e) =>
                    (groupMemberInput = {
                      ...groupMemberInput,
                      [group.id]: e.currentTarget.value,
                    })}
                  class="min-h-8 rounded border border-neutral-200 px-2 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                />
                <Button size="sm" onclick={() => addGroupMember(group)}>
                  Add
                </Button>
              </div>
              {#if expandedSubject === `group:${group.id}`}
                <GrantsEditor
                  subject={`group:${group.id}`}
                  {scopeOptions}
                  grantsByScope={subjectGrants[`group:${group.id}`] ?? {}}
                  onSave={(scope, roles) =>
                    saveSubjectRoles(`group:${group.id}`, scope, roles)}
                />
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {:else if section === "invites"}
      <section
        class="grid gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
      >
        <h2 class="text-base font-semibold">
          Account Invites ({invites.length})
        </h2>
        <form class="flex flex-wrap items-center gap-2" onsubmit={createInvite}>
          <input
            type="text"
            placeholder="Invite label"
            bind:value={inviteLabel}
            class="min-h-9 flex-1 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
          <select
            bind:value={inviteGroupId}
            class="min-h-9 rounded-lg border border-neutral-200 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          >
            <option value="">No group</option>
            {#each groups as g (g.id)}
              <option value={g.id}>{g.name}</option>
            {/each}
          </select>
          <label class="inline-flex items-center gap-1.5 text-xs">
            <input type="checkbox" bind:checked={inviteAllowSignup} />
            Allow local signup
          </label>
          <Button type="submit" size="sm" variant="primary">
            Create invite
          </Button>
        </form>

        {#if inviteUrl}
          <div
            class="grid justify-items-center gap-2 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800"
          >
            {#if inviteQr}
              <img src={inviteQr} alt="Account invite QR" class="h-44 w-44" />
            {/if}
            <code class="break-all text-xs">{inviteUrl}</code>
          </div>
        {/if}

        <ul class="grid gap-2">
          {#each invites as inv (inv.id)}
            <li
              class="flex items-center justify-between rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
            >
              <div>
                <span class="font-medium">{inv.label || "Account invite"}</span>
                <span class="ml-2 text-xs text-neutral-500">
                  expires {new Date(inv.expiresAt).toLocaleString()}
                </span>
              </div>
              <Button
                size="sm"
                variant="danger"
                onclick={() => deleteInvite(inv.id)}
              >
                Delete
              </Button>
            </li>
          {/each}
        </ul>
      </section>
    {:else}
      <section
        class="grid gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
      >
        <div>
          <h2 class="text-base font-semibold">
            Displays & Display Groups ({displayGroups.length})
          </h2>
          <p class="text-xs text-neutral-500">
            Group paired displays (Projector, Confidence Monitor, OBS) so
            casting switches all screens together while keeping independent
            layouts.
          </p>
        </div>

        <form class="flex flex-wrap gap-2" onsubmit={createDisplayGroup}>
          <input
            type="text"
            placeholder="Display Group name (e.g. Sanctuary)"
            bind:value={newDgName}
            class="min-h-9 flex-1 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            required
          />
          <Button type="submit" size="sm" variant="primary">
            Create Display Group
          </Button>
        </form>

        <ul class="grid gap-3">
          {#each displayGroups as dg (dg.id)}
            <li
              class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <div class="flex items-center justify-between gap-2">
                <div>
                  <span class="font-medium">{dg.name}</span>
                  <code class="ml-1.5 text-xs text-neutral-500">
                    displayGroup:{dg.id}
                  </code>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  onclick={() => deleteDisplayGroup(dg.id)}
                >
                  Delete
                </Button>
              </div>

              <div class="flex flex-wrap gap-2">
                {#each clients.filter((c) => c.kind === "display") as disp (disp.id)}
                  <label
                    class="inline-flex items-center gap-1.5 rounded border border-neutral-200 px-2 py-1 text-xs dark:border-neutral-700"
                  >
                    <input
                      type="checkbox"
                      checked={dg.displayClientIds.includes(disp.id)}
                      onchange={() => toggleDisplayInGroup(dg, disp.id)}
                    />
                    {disp.label} ({disp.code})
                  </label>
                {/each}
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  placeholder="Grant cast to user:<id>, group:<id>, or client:<id>"
                  value={dgCastSubject[dg.id] ?? ""}
                  oninput={(e) =>
                    (dgCastSubject = {
                      ...dgCastSubject,
                      [dg.id]: e.currentTarget.value,
                    })}
                  class="min-h-8 flex-1 rounded border border-neutral-200 px-2 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                />
                <Button size="sm" onclick={() => grantDisplayGroupCast(dg)}>
                  Grant cast
                </Button>
              </div>
            </li>
          {/each}
        </ul>
      </section>

      <section
        class="grid gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
      >
        <div>
          <h2 class="text-base font-semibold">
            Paired Displays & Band Tablets ({clients.length})
          </h2>
          <p class="text-xs text-neutral-500">
            Admin-paired devices with trusted labels and verification codes.
            Clients can never hold server admin rights.
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <input
            type="text"
            placeholder="Trusted label (e.g. Front Projector, Keys iPad)"
            bind:value={pairLabel}
            class="min-h-9 flex-1 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
          <select
            bind:value={pairKind}
            class="min-h-9 rounded-lg border border-neutral-200 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          >
            <option value="display">Display</option>
            <option value="tablet">Band Tablet</option>
          </select>
          <Button size="sm" variant="primary" onclick={() => createPairing()}>
            Pair device (10m)
          </Button>
        </div>

        {#if pairUrl}
          <div
            class="grid justify-items-center gap-2 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800"
          >
            {#if pairQr}
              <img src={pairQr} alt="Device pairing QR" class="h-44 w-44" />
            {/if}
            <code class="break-all text-xs">{pairUrl}</code>
          </div>
        {/if}

        <ul class="grid gap-2">
          {#each clients as client (client.id)}
            <li
              class="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span class="font-medium">{client.label}</span>
                  <Badge>{client.code}</Badge>
                  {#if client.kind}
                    <Badge>{client.kind}</Badge>
                  {/if}
                </div>
                <div class="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    onclick={() => toggleExpand(`client:${client.id}`)}
                  >
                    Roles
                  </Button>
                  <Button size="sm" onclick={() => createPairing(client.id)}>
                    Reconnect
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onclick={() => revokeClient(client.id)}
                  >
                    Revoke
                  </Button>
                </div>
              </div>
              {#if expandedSubject === `client:${client.id}`}
                <GrantsEditor
                  subject={`client:${client.id}`}
                  {scopeOptions}
                  grantsByScope={subjectGrants[`client:${client.id}`] ?? {}}
                  disabledRolesByScope={{
                    server: ["admin", "createLibraries"],
                  }}
                  onSave={(scope, roles) =>
                    saveSubjectRoles(`client:${client.id}`, scope, roles)}
                />
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}
</div>
