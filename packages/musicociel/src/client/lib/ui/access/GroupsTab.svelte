<script lang="ts">
  import { confirmAction } from "#lib/confirm.svelte";
  import { onMount } from "svelte";
  import type { DirectoryEntry } from "@musicociel/auth";
  import { apiErrorMessage } from "../../api-errors.js";
  import {
    blockedClientRoles,
    rolesNotAppliedToDevices,
    groupMembershipRestriction,
  } from "../../group-client-access.js";
  import * as m from "../../paraglide/messages.js";
  import { PagedList } from "../../paged-list.svelte.js";
  import {
    invalidateSubjects,
    resolveSubjects,
  } from "../../subjects.svelte.js";
  import Button from "../Button.svelte";
  import PagedListView from "../PagedList.svelte";
  import SubjectAccess from "../SubjectAccess.svelte";
  import SubjectChip from "../SubjectChip.svelte";
  import SubjectPicker from "../SubjectPicker.svelte";

  interface GroupRow {
    id: string;
    name: string;
    members: string[];
    grants: Array<{ scope: string; roles: string[] }>;
  }

  const groups = new PagedList<GroupRow>("/api/auth/groups");
  let newGroupName = $state("");
  let expandedGroup = $state<string | undefined>(undefined);
  let expandedAccess = $state<string | undefined>(undefined);
  let members = $state<Record<string, Map<string, DirectoryEntry>>>({});
  let error = $state("");
  let errorMessage = $state("");

  async function createGroup(event: Event) {
    event.preventDefault();
    error = "";
    errorMessage = "";
    const response = await fetch("/api/auth/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newGroupName.trim() }),
    });
    if (!response.ok) {
      error = "create_failed";
      return;
    }
    newGroupName = "";
    await groups.reload();
  }

  async function toggleGroup(group: GroupRow) {
    if (expandedGroup === group.id) {
      expandedGroup = undefined;
      return;
    }
    expandedGroup = group.id;
    members = {
      ...members,
      [group.id]: await resolveSubjects(group.members),
    };
  }

  async function updateMembers(
    group: GroupRow,
    update: { addMembers?: string[]; removeMembers?: string[] },
  ) {
    error = "";
    errorMessage = "";
    const response = await fetch(
      `/api/auth/groups/${encodeURIComponent(group.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      },
    );
    if (!response.ok) {
      error = "update_failed";
      const data = (await response.json().catch(() => ({}))) as {
        error?: unknown;
        blockedRoles?: unknown;
        devices?: unknown;
      };
      errorMessage = apiErrorMessage(
        data.error,
        () => m.groupUpdateFailed(),
        data,
      );
      return;
    }
    invalidateSubjects();
    await groups.reload();
    const refreshed = groups.items.find((item) => item.id === group.id);
    if (refreshed) {
      members = {
        ...members,
        [group.id]: await resolveSubjects(refreshed.members),
      };
    }
  }

  async function deleteGroup(group: GroupRow) {
    error = "";
    errorMessage = "";
    const confirmed = await confirmAction({
      title: group.name,
      message: m.confirmDeleteGroup({ name: group.name }),
      confirmLabel: m.delete(),
    });
    if (!confirmed) return;
    const response = await fetch(
      `/api/auth/groups/${encodeURIComponent(group.id)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      error = "delete_failed";
      return;
    }
    await groups.reload();
  }

  function groupMemberEntry(groupId: string, subject: string): DirectoryEntry {
    return (
      members[groupId]?.get(subject) ?? {
        subject,
        kind: subject.startsWith("user:")
          ? "user"
          : subject.startsWith("client:")
            ? "client"
            : "group",
        name: m.unknownSubject(),
      }
    );
  }

  function blockedRolesForGroup(group: GroupRow) {
    return blockedClientRoles(group.grants);
  }

  onMount(() => void groups.reload());
</script>

<section
  class="grid min-w-0 gap-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
>
  <div class="grid gap-3">
    <h2 class="text-base font-semibold">{m.accessGroupsTitle()}</h2>
    <form class="flex min-w-0 flex-wrap gap-2" onsubmit={createGroup}>
      <input
        required
        placeholder={m.groupNamePlaceholder()}
        bind:value={newGroupName}
        class="min-h-10 min-w-0 flex-1 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
      />
      <Button type="submit" variant="primary">{m.createGroup()}</Button>
    </form>
  </div>
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {errorMessage ||
        (error === "create_failed"
          ? m.groupCreateFailed()
          : error === "delete_failed"
            ? m.groupDeleteFailed()
            : m.groupUpdateFailed())}
    </p>
  {/if}

  <PagedListView
    list={groups}
    placeholder={m.searchGroups()}
    emptyText={m.noGroups()}
    key={(group) => group.id}
  >
    {#snippet row(group: GroupRow)}
      <article
        class="grid min-w-0 gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
      >
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <span class="min-w-0 truncate font-medium">{group.name}</span>
          <div class="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onclick={() => void toggleGroup(group)}
            >
              {expandedGroup === group.id ? m.close() : m.members()}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onclick={() =>
                (expandedAccess =
                  expandedAccess === group.id ? undefined : group.id)}
            >
              {m.access()}
            </Button>
            <Button
              size="sm"
              variant="danger"
              onclick={() => void deleteGroup(group)}
            >
              {m.delete()}
            </Button>
          </div>
        </div>
        {#if expandedGroup === group.id}
          <div class="grid min-w-0 gap-3">
            <div class="flex min-w-0 flex-wrap gap-2">
              {#each group.members as subject (subject)}
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                  <SubjectChip
                    entry={groupMemberEntry(group.id, subject)}
                    onRemove={() =>
                      void updateMembers(group, { removeMembers: [subject] })}
                  />
                  {#if subject.startsWith("client:") && blockedRolesForGroup(group).length > 0}
                    <span class="text-xs text-amber-800 dark:text-amber-200">
                      {rolesNotAppliedToDevices(blockedRolesForGroup(group))}
                    </span>
                  {/if}
                </div>
              {/each}
            </div>
            {#if blockedRolesForGroup(group).length > 0}
              <p class="text-sm text-amber-800 dark:text-amber-200" role="note">
                {groupMembershipRestriction(blockedRolesForGroup(group))}
              </p>
            {/if}
            <SubjectPicker
              kinds={blockedRolesForGroup(group).length > 0
                ? ["user"]
                : ["user", "client"]}
              exclude={group.members}
              placeholder={m.addGroupMember()}
              onPick={(entry) =>
                void updateMembers(group, { addMembers: [entry.subject] })}
            />
          </div>
        {/if}
        {#if expandedAccess === group.id}
          <SubjectAccess
            subject={`group:${group.id}`}
            groupMembers={group.members}
          />
        {/if}
      </article>
    {/snippet}
  </PagedListView>
</section>
