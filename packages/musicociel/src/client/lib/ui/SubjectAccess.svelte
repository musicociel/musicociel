<script lang="ts">
  import type { DirectoryEntry } from "@musicociel/auth";
  import { clientAllowed, rolesForScope } from "../../../protocol/rights.js";
  import { loadApiConfig } from "#lib/api";
  import { loadScopeOptions, type ScopeOption } from "../access-scopes.js";
  import * as m from "../paraglide/messages.js";
  import { invalidateSubjects, resolveSubjects } from "../subjects.svelte.js";
  import { rightLabel, scopeLabel } from "../rights-labels.js";
  import { apiErrorMessage } from "../api-errors.js";
  import {
    clientDisallowedRoles,
    groupDeviceRoleRestriction,
  } from "../group-client-access.js";
  import Button from "./Button.svelte";
  import RightsPicker from "./RightsPicker.svelte";
  import SubjectChip from "./SubjectChip.svelte";

  interface GrantRow {
    scope: string;
    roles: string[];
  }

  interface Props {
    subject: string;
    summary?: boolean;
    groupMembers?: readonly string[];
  }

  let { subject, summary = false, groupMembers = [] }: Props = $props();
  let grants = $state<GrantRow[]>([]);
  let scopeOptions = $state<ScopeOption[]>([]);
  let scopeNames = $state<Record<string, string>>({});
  let subjectEntry = $state<DirectoryEntry | undefined>(undefined);
  let groupMemberEntries = $state<Map<string, DirectoryEntry>>(new Map());
  let selectedScope = $state("");
  let newRoles = $state<string[]>([]);
  let drafts = $state<Record<string, string[]>>({});
  let loading = $state(true);
  let saving = $state(false);
  let error = $state("");
  let errorMessage = $state("");

  const isClient = $derived(subject.startsWith("client:"));
  const isGroup = $derived(subject.startsWith("group:"));
  const groupDeviceLabels = $derived(
    groupMembers
      .filter((member) => member.startsWith("client:"))
      .map(
        (member) =>
          groupMemberEntries.get(member)?.name ??
          member.slice("client:".length),
      ),
  );
  const availableScopes = $derived(
    scopeOptions.filter(
      (option) => !grants.some((grant) => grant.scope === option.scope),
    ),
  );
  const newScope = $derived(
    availableScopes.find((option) => option.scope === selectedScope) ??
      availableScopes[0],
  );

  function availableRoles(scope: string): string[] {
    return (
      scopeOptions.find((option) => option.scope === scope)?.roles ??
      rolesForScope(scope)
    ).filter((role) => !isClient || clientAllowed(scope, role));
  }

  function disabledRoles(scope: string): string[] {
    return isGroup && groupDeviceLabels.length > 0
      ? clientDisallowedRoles(scope, availableRoles(scope))
      : [];
  }

  function restrictionNote(scope: string): string {
    return disabledRoles(scope).length > 0
      ? groupDeviceRoleRestriction(groupDeviceLabels)
      : "";
  }

  function readableScope(scope: string): string {
    return (
      scopeOptions.find((option) => option.scope === scope)?.label ??
      scopeLabel(scope, scopeNames[scope] ?? "")
    );
  }

  async function refresh() {
    loading = true;
    error = "";
    errorMessage = "";
    try {
      const [configResult, grantResult, namesResult] = await Promise.all([
        loadApiConfig(),
        fetch(`/api/auth/grants?subject=${encodeURIComponent(subject)}`, {
          cache: "no-store",
        }),
        resolveSubjects([subject, ...groupMembers]),
      ]);
      subjectEntry = namesResult.get(subject);
      groupMemberEntries = namesResult;
      if (!grantResult.ok) throw new Error("grant_list_failed");
      const data = (await grantResult.json()) as { grants: GrantRow[] };
      grants = data.grants ?? [];
      drafts = Object.fromEntries(
        grants.map((grant) => [grant.scope, [...grant.roles]]),
      );
      scopeOptions = await loadScopeOptions(configResult);
      selectedScope =
        availableScopes.find((option) => option.scope === selectedScope)
          ?.scope ??
        scopeOptions.find(
          (option) => !grants.some((grant) => grant.scope === option.scope),
        )?.scope ??
        "";
      const groups = new Map(
        configResult.displayGroups.map((group) => [group.id, group.name]),
      );
      for (const option of scopeOptions) {
        if (option.scope.startsWith("displayGroup:")) {
          scopeNames[option.scope] =
            groups.get(option.scope.slice("displayGroup:".length)) ?? "";
        }
      }
    } catch {
      error = "load_failed";
    } finally {
      loading = false;
    }
  }

  async function saveGrant(scope: string, roles: string[]) {
    saving = true;
    error = "";
    errorMessage = "";
    try {
      const response = await fetch("/api/auth/grants", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject,
          scope,
          roles: roles.filter(
            (role) =>
              availableRoles(scope).includes(role) &&
              (!isGroup ||
                groupDeviceLabels.length === 0 ||
                !clientDisallowedRoles(scope, [role]).includes(role)),
          ),
        }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as {
          error?: unknown;
          blockedRoles?: unknown;
          devices?: unknown;
        };
        errorMessage = apiErrorMessage(
          data.error,
          () => m.accessUpdateFailed(),
          data,
        );
        throw new Error("grant_update_failed");
      }
      invalidateSubjects();
      await refresh();
    } catch {
      error = "update_failed";
    } finally {
      saving = false;
    }
  }

  function onNewScope(scope: string) {
    selectedScope = scope;
    newRoles = [];
  }

  function addAccess() {
    if (!newScope || newRoles.length === 0) return;
    void saveGrant(newScope.scope, newRoles);
  }

  function summaryLines(): string[] {
    return grants.flatMap((grant) =>
      grant.roles.map((role) => {
        if (role === "viewer" && grant.scope.startsWith("library:")) {
          return m.viewerSongs();
        }
        if (role === "cast" && grant.scope.startsWith("displayGroup:")) {
          const groupName = scopeNames[grant.scope] ?? "";
          return m.castToGroup({ name: groupName });
        }
        return m.roleOnScope({
          role: rightLabel(role, grant.scope),
          scope: readableScope(grant.scope),
        });
      }),
    );
  }

  $effect(() => {
    void subject;
    void groupMembers;
    void refresh();
  });
</script>

{#if summary}
  {#if loading}
    <span class="text-xs text-neutral-500">{m.loading()}</span>
  {:else if grants.length === 0}
    <span class="text-xs text-neutral-500">{m.noAccessYet()}</span>
  {:else}
    <span class="text-xs text-neutral-600 dark:text-neutral-300">
      {summaryLines().join(" · ")}
    </span>
  {/if}
{:else}
  <section
    class="grid min-w-0 gap-3 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/60"
  >
    {#if error}
      <p class="text-sm text-red-700 dark:text-red-300" role="alert">
        {errorMessage ||
          (error === "update_failed"
            ? m.accessUpdateFailed()
            : m.listLoadFailed())}
      </p>
    {/if}
    {#if subjectEntry}
      <SubjectChip entry={subjectEntry} />
    {/if}
    {#if loading && grants.length === 0}
      <p class="text-xs text-neutral-500">{m.loading()}</p>
    {:else if grants.length === 0}
      <p class="text-sm text-neutral-500">{m.noAccessYet()}</p>
    {:else}
      <ul class="grid min-w-0 gap-2">
        {#each grants as grant (grant.scope)}
          <li
            class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900"
          >
            <div
              class="flex min-w-0 flex-wrap items-center justify-between gap-2"
            >
              <span class="text-sm font-medium">
                {readableScope(grant.scope)}
              </span>
              <div class="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={saving}
                  onclick={() =>
                    void saveGrant(
                      grant.scope,
                      drafts[grant.scope] ?? grant.roles,
                    )}
                >
                  {m.save()}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={saving}
                  onclick={() => void saveGrant(grant.scope, [])}
                >
                  {m.remove()}
                </Button>
              </div>
            </div>
            <RightsPicker
              scope={grant.scope}
              availableRights={availableRoles(grant.scope)}
              disabledRights={disabledRoles(grant.scope)}
              selected={drafts[grant.scope] ?? grant.roles}
              onchange={(next) => (drafts = { ...drafts, [grant.scope]: next })}
            />
            {#if restrictionNote(grant.scope)}
              <p class="text-xs text-amber-800 dark:text-amber-200" role="note">
                {restrictionNote(grant.scope)}
              </p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if availableScopes.length > 0}
      <div
        class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
      >
        <label class="grid gap-1 text-xs font-medium">
          <span>{m.addAccess()}</span>
          <select
            value={newScope?.scope ?? ""}
            onchange={(event) => onNewScope(event.currentTarget.value)}
            class="min-h-9 rounded-lg border border-neutral-200 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          >
            {#each availableScopes as option (option.scope)}
              <option value={option.scope}>{option.label}</option>
            {/each}
          </select>
        </label>
        {#if newScope}
          <RightsPicker
            scope={newScope.scope}
            availableRights={availableRoles(newScope.scope)}
            disabledRights={disabledRoles(newScope.scope)}
            bind:selected={newRoles}
          />
          {#if restrictionNote(newScope.scope)}
            <p class="text-xs text-amber-800 dark:text-amber-200" role="note">
              {restrictionNote(newScope.scope)}
            </p>
          {/if}
          <Button
            size="sm"
            variant="primary"
            disabled={saving || newRoles.length === 0}
            onclick={addAccess}
          >
            {m.save()}
          </Button>
        {/if}
      </div>
    {/if}
  </section>
{/if}
