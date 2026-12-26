<script lang="ts">
  import { onMount } from "svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { diffRights } from "../access-links.js";
  import type { ScopeOption } from "../access-scopes.js";
  import { rightLabel } from "../rights-labels.js";
  import Button from "./Button.svelte";
  import GrantsEditor from "./GrantsEditor.svelte";

  interface UserGrant {
    scope: string;
    rights: string[];
  }

  interface LinkedIdentity {
    provider: string;
    subject: string;
    username?: string;
  }

  interface ManagedUser {
    id: string;
    name: string;
    email?: string;
    localUsername?: string;
    identities?: LinkedIdentity[];
    local: boolean;
    disabled?: boolean;
    grants: UserGrant[];
  }

  interface Props {
    scopeOptions: ScopeOption[];
  }

  let { scopeOptions }: Props = $props();
  let users = $state<ManagedUser[]>([]);
  let loading = $state(true);
  let error = $state("");
  let newUsername = $state("");
  let newDisplayName = $state("");
  let newPassword = $state("");
  let busyId = $state("");
  let expandedUserId = $state("");
  let draftGrants = $state<UserGrant[]>([]);

  async function loadUsers() {
    loading = true;
    error = "";
    try {
      const response = await fetch("/api/auth/users", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      users = (await response.json()) as ManagedUser[];
    } catch {
      error = m.error();
    } finally {
      loading = false;
    }
  }

  async function createUser(event: Event) {
    event.preventDefault();
    busyId = "__create__";
    error = "";
    try {
      const response = await fetch("/api/auth/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: newUsername.trim(),
          name: newDisplayName.trim() || undefined,
          password: newPassword,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        error = body.error ?? m.error();
        return;
      }
      newUsername = "";
      newDisplayName = "";
      newPassword = "";
      await loadUsers();
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  function openUser(user: ManagedUser) {
    if (expandedUserId === user.id) {
      expandedUserId = "";
      return;
    }
    expandedUserId = user.id;
    draftGrants = user.grants.map((g) => ({
      scope: g.scope,
      rights: [...g.rights],
    }));
  }

  async function saveGrants(user: ManagedUser) {
    busyId = user.id;
    error = "";
    try {
      const allScopes = new Set([
        ...user.grants.map((g) => g.scope),
        ...draftGrants.map((g) => g.scope),
      ]);
      for (const scope of allScopes) {
        const before = user.grants.find((g) => g.scope === scope)?.rights ?? [];
        const after = draftGrants.find((g) => g.scope === scope)?.rights ?? [];
        const { add, remove } = diffRights(before, after);
        if (add.length === 0 && remove.length === 0) continue;
        const response = await fetch(
          `/api/auth/users/${encodeURIComponent(user.id)}/grants`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope, add, remove }),
          },
        );
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error ?? `HTTP ${response.status}`);
        }
      }
      expandedUserId = "";
      await loadUsers();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : m.error();
    } finally {
      busyId = "";
    }
  }

  async function deleteUser(user: ManagedUser) {
    if (!window.confirm(m.confirmDeleteUser({ name: user.name }))) return;
    busyId = user.id;
    error = "";
    try {
      const response = await fetch(
        `/api/auth/users/${encodeURIComponent(user.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        error = body.error ?? m.error();
        return;
      }
      await loadUsers();
    } catch {
      error = m.error();
    } finally {
      busyId = "";
    }
  }

  onMount(() => {
    void loadUsers();
  });
</script>

<div class="grid gap-4">
  {#if error}
    <p
      role="alert"
      class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/60 dark:text-red-300"
    >
      {error}
    </p>
  {/if}

  <form
    onsubmit={createUser}
    class="grid gap-2 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900 sm:grid-cols-4"
  >
    <input
      type="text"
      bind:value={newUsername}
      placeholder={m.username()}
      required
      autocapitalize="none"
      class="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-800"
    />
    <input
      type="text"
      bind:value={newDisplayName}
      placeholder={m.displayName()}
      class="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-800"
    />
    <input
      type="password"
      bind:value={newPassword}
      placeholder={m.password()}
      required
      minlength={8}
      class="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-800"
    />
    <Button type="submit" disabled={busyId === "__create__"}>
      {m.createUser()}
    </Button>
  </form>

  {#if !loading && users.length === 0}
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{m.noUsers()}</p>
  {:else}
    <div class="grid gap-2">
      {#each users as user (user.id)}
        <div
          class="grid gap-3 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="grid gap-0.5">
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="font-semibold text-neutral-900 dark:text-neutral-100"
                >
                  {user.name}
                </span>
                {#if user.localUsername}
                  <code class="text-xs text-neutral-500">
                    local:{user.localUsername}
                  </code>
                {/if}
                {#each user.identities ?? [] as ident (`${ident.provider}:${ident.subject}`)}
                  <span
                    class="rounded bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                  >
                    {ident.provider}:{ident.username ?? ident.subject}
                  </span>
                {/each}
              </div>
              {#if user.grants.length > 0}
                <p class="text-xs text-neutral-600 dark:text-neutral-400">
                  {user.grants
                    .map(
                      (g) =>
                        `${g.scope}: ${g.rights.map((r) => rightLabel(g.scope, r)).join(", ")}`,
                    )
                    .join(" · ")}
                </p>
              {/if}
            </div>
            <div class="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onclick={() => openUser(user)}
              >
                {m.edit()}
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busyId === user.id}
                onclick={() => void deleteUser(user)}
              >
                {m.deleteUser()}
              </Button>
            </div>
          </div>

          {#if expandedUserId === user.id}
            <div
              class="grid gap-3 border-t border-neutral-200 pt-3 dark:border-neutral-800"
            >
              <GrantsEditor
                {scopeOptions}
                grants={draftGrants}
                onchange={(next) => (draftGrants = next)}
                minGrants={0}
              />
              <div class="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onclick={() => (expandedUserId = "")}
                >
                  {m.cancel()}
                </Button>
                <Button
                  size="sm"
                  disabled={busyId === user.id}
                  onclick={() => void saveGrants(user)}
                >
                  {m.save()}
                </Button>
              </div>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
