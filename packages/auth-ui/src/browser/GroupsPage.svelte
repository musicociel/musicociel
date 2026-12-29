<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import ConfirmDialog from "@musicociel/ui/ConfirmDialog.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { ChevronLeft, Plus, UsersRound } from "@lucide/svelte";
  import type { ListedGroupInfo } from "@musicociel/auth/client";
  import { authClient, type UiConfig } from "./api";
  import GrantEditor from "./GrantEditor.svelte";
  import SubjectPicker from "./SubjectPicker.svelte";
  import {
    authUiErrorText,
    entityInitials,
    saveSubjectGrantDiff,
    type Translate,
  } from "./page-utils";

  interface Props {
    config: UiConfig;
    id?: string;
    t: Translate;
  }

  let { config, id, t }: Props = $props();

  const pageSize = 20;
  let groups = $state<ListedGroupInfo[]>([]);
  let total = $state(0);
  let query = $state("");
  let listRequest = 0;
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");
  let busy = $state(false);
  let showCreate = $state(false);
  let newName = $state("");

  let group = $state<ListedGroupInfo | undefined>();
  let editName = $state("");
  let memberInput = $state("");
  let memberNames = $state<Record<string, string>>({});
  let originalGrants = $state<
    Array<{ scope: string; roles: string[]; level: "ordinary" | "admin" }>
  >([]);
  let editedGrants = $state<Array<{ scope: string; roles: string[] }>>([]);
  let pendingDelete = $state(false);

  function fail(cause: unknown) {
    error = authUiErrorText(t, cause);
  }

  async function run(action: () => Promise<void>) {
    error = "";
    notice = "";
    busy = true;
    try {
      await action();
    } catch (cause) {
      fail(cause);
    } finally {
      busy = false;
    }
  }

  async function resolveMemberNames(items: ListedGroupInfo[]) {
    const subjects = [...new Set(items.flatMap((item) => item.members))].filter(
      (subject) => !memberNames[subject],
    );
    if (subjects.length === 0) return;
    try {
      const result = await authClient.directory({
        subjects: subjects.join(","),
        limit: 200,
      });
      memberNames = {
        ...memberNames,
        ...Object.fromEntries(
          result.items.map((entry) => [entry.subject, entry.name]),
        ),
      };
    } catch {
      // IDs remain readable fallbacks.
    }
  }

  async function loadList(append = false) {
    const request = ++listRequest;
    try {
      const result = await authClient.listGroups({
        q: query,
        offset: append ? groups.length : 0,
        limit: pageSize,
      });
      if (request !== listRequest) return;
      groups = append ? [...groups, ...result.items] : result.items;
      total = result.total;
      await resolveMemberNames(groups);
    } catch (cause) {
      if (request === listRequest) fail(cause);
    } finally {
      if (request === listRequest) loading = false;
    }
  }

  async function loadDetail() {
    if (!id) return;
    loading = true;
    try {
      const result = await authClient.getGroup(id);
      group = result.group;
      editName = result.group.name;
      originalGrants = result.group.grants.filter(
        (grant) => !grant.scope.startsWith("auth"),
      );
      editedGrants = originalGrants.map((grant) => ({
        scope: grant.scope,
        roles: [...grant.roles],
      }));
      await resolveMemberNames([result.group]);
    } catch (cause) {
      fail(cause);
    } finally {
      loading = false;
    }
  }

  async function createGroup(event: Event) {
    event.preventDefault();
    await run(async () => {
      await authClient.createGroup(newName.trim());
      newName = "";
      showCreate = false;
      await loadList();
    });
  }

  async function saveGroup(event: Event) {
    event.preventDefault();
    if (!group) return;
    await run(async () => {
      const result = await authClient.updateGroup(group!.id, {
        name: editName.trim(),
      });
      group = { ...group!, ...result.group, grants: group!.grants };
      notice = t("profileSaved");
    });
  }

  async function addMember() {
    if (!group || !memberInput) return;
    await run(async () => {
      const result = await authClient.updateGroup(group!.id, {
        addMembers: [memberInput],
      });
      group = { ...group!, ...result.group, grants: group!.grants };
      memberInput = "";
      await resolveMemberNames([group!]);
    });
  }

  async function removeMember(subject: string) {
    if (!group) return;
    await run(async () => {
      const result = await authClient.updateGroup(group!.id, {
        removeMembers: [subject],
      });
      group = { ...group!, ...result.group, grants: group!.grants };
    });
  }

  async function saveAccess() {
    if (!group) return;
    await run(async () => {
      await saveSubjectGrantDiff(
        authClient,
        `group:${group!.id}`,
        originalGrants,
        editedGrants,
      );
      notice = t("accessUpdated");
      await loadDetail();
    });
  }

  async function deleteGroup() {
    if (!group) return;
    await run(async () => {
      await authClient.deleteGroup(group!.id);
      window.location.href = "/auth/groups";
    });
  }

  const initiallyLoad = () => {
    if (id) void loadDetail();
    else void loadList();
  };
  initiallyLoad();
</script>

<div class="grid gap-4">
  {#if id}
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <Button
          variant="ghost"
          size="sm"
          icon={ChevronLeft}
          ariaLabel={t("backToList")}
          onclick={() => (window.location.href = "/auth/groups")}
        >
          <span class="hidden sm:inline">{t("backToList")}</span>
        </Button>
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-bold tracking-tight">
            {group?.name ?? t("groups")}
          </h1>
          {#if group}
            <p class="text-sm text-neutral-500 dark:text-neutral-400">
              {group.members.length}
              {t("members").toLowerCase()}
            </p>
          {/if}
        </div>
      </div>
    </div>
  {:else}
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <div
          class="rounded-xl bg-brand-100 p-2 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
        >
          <UsersRound size={22} aria-hidden="true" />
        </div>
        <div>
          <h1 class="text-2xl font-bold tracking-tight">{t("groups")}</h1>
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {total}
            {t("groups").toLowerCase()}
          </p>
        </div>
      </div>
      <Button icon={Plus} onclick={() => (showCreate = !showCreate)}>
        {t("newGroup")}
      </Button>
    </div>
  {/if}

  {#if error}<Alert variant="error">{error}</Alert>{/if}
  {#if notice}<Alert variant="success">{notice}</Alert>{/if}

  {#if loading}
    <div class="grid gap-2">
      {#each [0, 1, 2, 3] as index (index)}
        <div
          class="h-16 animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900"
        ></div>
      {/each}
    </div>
  {:else if !id}
    {#if showCreate}
      <Card>
        <form class="flex flex-wrap gap-2" onsubmit={createGroup}>
          <input
            class={`${inputClass} min-w-56 flex-1`}
            placeholder={t("groupName")}
            bind:value={newName}
            required
          />
          <Button type="submit" disabled={busy}>{t("create")}</Button>
        </form>
      </Card>
    {/if}
    <input
      class={inputClass}
      type="search"
      placeholder={t("searchGroups")}
      bind:value={query}
      oninput={() => void loadList()}
    />
    {#if groups.length === 0}
      <Card>
        <div class="grid justify-items-center gap-2 py-8 text-center">
          <UsersRound class="text-neutral-400" size={32} aria-hidden="true" />
          <p class="text-sm text-neutral-500 dark:text-neutral-400">
            {t("noGroups")}
          </p>
        </div>
      </Card>
    {:else}
      <div class="grid gap-2">
        {#each groups as item (item.id)}
          <a
            href={`/auth/groups/${encodeURIComponent(item.id)}`}
            class="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm transition hover:border-brand-300 hover:shadow dark:border-neutral-800 dark:bg-neutral-900"
          >
            <div
              class="grid size-10 shrink-0 place-items-center rounded-full bg-brand-100 text-sm font-bold text-brand-800 dark:bg-brand-950 dark:text-brand-100"
            >
              {entityInitials(item.name)}
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{item.name}</p>
              <p class="text-sm text-neutral-500 dark:text-neutral-400">
                {item.members.length}
                {t("members").toLowerCase()}
              </p>
            </div>
          </a>
        {/each}
      </div>
      <div
        class="flex items-center justify-between text-sm text-neutral-500 dark:text-neutral-400"
      >
        <span>{t("showingCount", { shown: groups.length, total })}</span>
        {#if groups.length < total}
          <Button
            size="sm"
            variant="secondary"
            onclick={() => void loadList(true)}
          >
            {t("loadMore")}
          </Button>
        {/if}
      </div>
    {/if}
  {:else if group}
    <div
      class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.75fr)]"
    >
      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <form class="grid gap-3" onsubmit={saveGroup}>
            <h2 class="font-semibold">{t("details")}</h2>
            <Field label={t("groupName")}>
              <input class={inputClass} bind:value={editName} required />
            </Field>
            <div>
              <Button type="submit" disabled={busy}>{t("save")}</Button>
            </div>
          </form>
        </Card>
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">{t("members")}</h2>
            {#if group.members.length === 0}
              <p class="text-sm text-neutral-500 dark:text-neutral-400">
                {t("empty")}
              </p>
            {:else}
              <div class="flex flex-wrap gap-1.5">
                {#each group.members as subject (subject)}
                  <Badge>
                    <span>{memberNames[subject] ?? subject}</span>
                    <button
                      type="button"
                      class="ml-1 rounded-full px-1"
                      aria-label={`${t("removeMember")} ${memberNames[subject] ?? subject}`}
                      onclick={() => void removeMember(subject)}
                    >
                      ×
                    </button>
                  </Badge>
                {/each}
              </div>
            {/if}
            <div class="flex items-end gap-2">
              <SubjectPicker
                label={t("addMember")}
                bind:selectedSubject={memberInput}
                onSelect={() => undefined}
                {t}
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={!memberInput || busy}
                onclick={() => void addMember()}
              >
                {t("addMember")}
              </Button>
            </div>
          </div>
        </Card>
      </div>
      <div class="grid min-w-0 content-start gap-4">
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold">{t("directAccess")}</h2>
            <GrantEditor {config} bind:grants={editedGrants} {t} />
            <div>
              <Button disabled={busy} onclick={() => void saveAccess()}>
                {t("saveAccess")}
              </Button>
            </div>
          </div>
        </Card>
        <Card>
          <div class="grid gap-3">
            <h2 class="font-semibold text-rose-700 dark:text-rose-300">
              {t("delete")}
            </h2>
            <Button
              variant="danger"
              disabled={busy}
              onclick={() => (pendingDelete = true)}
            >
              {t("delete")}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  {/if}
</div>

{#if pendingDelete && group}
  <ConfirmDialog
    title={t("delete")}
    message={t("confirmDeleteNamed", { name: group.name })}
    confirmLabel={t("delete")}
    cancelLabel={t("cancel")}
    {busy}
    onCancel={() => (pendingDelete = false)}
    onConfirm={() => {
      pendingDelete = false;
      void deleteGroup();
    }}
  />
{/if}
