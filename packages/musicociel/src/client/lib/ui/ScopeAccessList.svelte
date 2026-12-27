<script lang="ts">
  import type { DirectoryEntry, DirectoryKind } from "@musicociel/auth";
  import { clientAllowed } from "../../../protocol/rights.js";
  import { apiErrorMessage } from "../api-errors.js";
  import {
    clientDisallowedRoles,
    groupDeviceRoleRestriction,
    loadGroupAccessInfo,
  } from "../group-client-access.js";
  import * as m from "../paraglide/messages.js";
  import { invalidateSubjects, resolveSubjects } from "../subjects.svelte.js";
  import Button from "./Button.svelte";
  import RightsPicker from "./RightsPicker.svelte";
  import SubjectChip from "./SubjectChip.svelte";
  import SubjectPicker from "./SubjectPicker.svelte";

  interface GrantRow {
    subject: string;
    roles: string[];
  }

  interface Props {
    scope: string;
    roles: readonly string[];
    kinds: readonly DirectoryKind[];
    defaultRoles: readonly string[];
    active?: boolean;
    refreshVersion?: number;
  }

  let {
    scope,
    roles,
    kinds,
    defaultRoles,
    active = true,
    refreshVersion = 0,
  }: Props = $props();
  let grants = $state<GrantRow[]>([]);
  let subjects = $state<Map<string, DirectoryEntry>>(new Map());
  let groupMembers = $state<Map<string, string[]>>(new Map());
  let selectedSubject = $state<DirectoryEntry | undefined>(undefined);
  let selectedRoles = $state<string[]>([]);
  let loading = $state(false);
  let error = $state("");
  let errorMessage = $state("");

  function allowedRoles(subject: string): string[] {
    return roles.filter(
      (role) => !subject.startsWith("client:") || clientAllowed(scope, role),
    );
  }

  function groupDeviceLabels(subject: string): string[] {
    if (!subject.startsWith("group:")) return [];
    const id = subject.slice("group:".length);
    return (groupMembers.get(id) ?? [])
      .filter((member) => member.startsWith("client:"))
      .map(
        (member) =>
          subjects.get(member)?.name ?? member.slice("client:".length),
      );
  }

  function disabledRoles(subject: string): string[] {
    return groupDeviceLabels(subject).length > 0
      ? clientDisallowedRoles(scope, allowedRoles(subject))
      : [];
  }

  function restrictionNote(subject: string): string {
    const devices = groupDeviceLabels(subject);
    return devices.length > 0 && disabledRoles(subject).length > 0
      ? groupDeviceRoleRestriction(devices)
      : "";
  }

  function subjectEntry(subject: string): DirectoryEntry {
    return (
      subjects.get(subject) ?? {
        subject,
        kind: subject.startsWith("user:")
          ? "user"
          : subject.startsWith("group:")
            ? "group"
            : subject.startsWith("client:")
              ? "client"
              : "anonymous",
        name: subject === "anonymous" ? m.everyonePublic() : m.unknownSubject(),
      }
    );
  }

  async function refresh() {
    if (!active) return;
    loading = true;
    error = "";
    errorMessage = "";
    try {
      const [response, groups] = await Promise.all([
        fetch(`/api/auth/grants?scope=${encodeURIComponent(scope)}`, {
          cache: "no-store",
        }),
        loadGroupAccessInfo().catch(() => []),
      ]);
      if (!response.ok) throw new Error("grant_list_failed");
      const data = (await response.json()) as { grants: GrantRow[] };
      grants = data.grants ?? [];
      groupMembers = new Map(groups.map((group) => [group.id, group.members]));
      subjects = await resolveSubjects([
        ...grants.map((grant) => grant.subject),
        ...groups.flatMap((group) => group.members),
      ]);
    } catch {
      error = "load_failed";
    } finally {
      loading = false;
    }
  }

  async function saveGrant(subject: string, nextRoles: string[]) {
    error = "";
    const filteredRoles = nextRoles.filter(
      (role) =>
        allowedRoles(subject).includes(role) &&
        !disabledRoles(subject).includes(role),
    );
    const response = await fetch("/api/auth/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, scope, roles: filteredRoles }),
    });
    if (!response.ok) {
      error = "update_failed";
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
      return;
    }
    invalidateSubjects();
    await refresh();
  }

  async function addSelectedSubject() {
    if (!selectedSubject) return;
    await saveGrant(selectedSubject.subject, selectedRoles);
    selectedSubject = undefined;
    selectedRoles = [];
  }

  function selectSubject(entry: DirectoryEntry) {
    selectedSubject = entry;
    selectedRoles = defaultRoles.filter(
      (role) =>
        allowedRoles(entry.subject).includes(role) &&
        !disabledRoles(entry.subject).includes(role),
    );
  }

  $effect(() => {
    void refreshVersion;
    void scope;
    if (active) void refresh();
  });
</script>

<section class="grid min-w-0 gap-3">
  {#if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {errorMessage ||
        (error === "update_failed"
          ? m.accessUpdateFailed()
          : m.listLoadFailed())}
    </p>
  {/if}
  {#if loading && grants.length === 0}
    <p class="text-sm text-neutral-500">{m.loading()}</p>
  {:else if grants.length === 0}
    <p class="text-sm text-neutral-500">{m.noAccessYet()}</p>
  {:else}
    <ul class="grid min-w-0 gap-2">
      {#each grants as grant (grant.subject)}
        <li
          class="grid min-w-0 gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
        >
          <div
            class="flex min-w-0 flex-wrap items-center justify-between gap-2"
          >
            <SubjectChip
              entry={subjectEntry(grant.subject)}
              onRemove={() => void saveGrant(grant.subject, [])}
            />
          </div>
          <RightsPicker
            {scope}
            availableRights={allowedRoles(grant.subject)}
            disabledRights={disabledRoles(grant.subject)}
            selected={grant.roles.filter((role) =>
              allowedRoles(grant.subject).includes(role),
            )}
            onchange={(next) => void saveGrant(grant.subject, next)}
          />
          {#if restrictionNote(grant.subject)}
            <p class="text-xs text-amber-800 dark:text-amber-200" role="note">
              {restrictionNote(grant.subject)}
            </p>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  <div
    class="grid min-w-0 gap-2 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/60"
  >
    <SubjectPicker
      {kinds}
      exclude={grants.map((grant) => grant.subject)}
      placeholder={m.findPeopleGroupsDevices()}
      onPick={selectSubject}
    />
    {#if selectedSubject}
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <SubjectChip entry={selectedSubject} />
        <RightsPicker
          {scope}
          availableRights={allowedRoles(selectedSubject.subject)}
          disabledRights={disabledRoles(selectedSubject.subject)}
          bind:selected={selectedRoles}
        />
        {#if restrictionNote(selectedSubject.subject)}
          <p class="text-xs text-amber-800 dark:text-amber-200" role="note">
            {restrictionNote(selectedSubject.subject)}
          </p>
        {/if}
        <Button
          size="sm"
          variant="primary"
          disabled={selectedRoles.length === 0}
          onclick={() => void addSelectedSubject()}
        >
          {m.grantAccess()}
        </Button>
      </div>
    {/if}
  </div>
</section>
