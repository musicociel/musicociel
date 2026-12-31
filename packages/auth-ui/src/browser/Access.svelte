<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { KeyRound } from "@lucide/svelte";
  import {
    authClient,
    formatAuthUiDate,
    subjectDisplayName,
    type UiConfig,
    type UiScope,
  } from "./api";
  import SubjectPicker from "./SubjectPicker.svelte";
  import ScopeRolesEditor from "./ScopeRolesEditor.svelte";
  import GrantLevelPicker from "./GrantLevelPicker.svelte";
  import DetailHeader from "./DetailHeader.svelte";
  import LinkButton from "@musicociel/ui/LinkButton.svelte";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    config: UiConfig;
    query: Record<string, string>;
    id?: string;
    locale: string;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  interface GrantRow {
    subject: string;
    scope: string;
    roles: string[];
    level: "ordinary" | "admin";
    lockedRoles?: string[];
    partiallyLockedRoles?: string[];
    inheritedRoles?: string[];
  }

  interface DirectoryItem {
    subject: string;
    kind: string;
    name: string;
    detail?: string;
  }

  let { config, query, id, locale, t }: Props = $props();

  const initialScope = () => id ?? query.scope ?? "";
  let scopeFilter = $state("");
  let selectedScope = $state(initialScope());
  let grants = $state<GrantRow[]>([]);
  let subjectNames = $state<Record<string, string>>({});
  let loadingGrants = $state(false);
  let error = $state("");
  let notice = $state("");
  let dirty = $state<Record<string, boolean>>({});
  let roleEdits = $state<Record<string, string[]>>({});

  let grantSubject = $state("");
  let selectedSubject = $state<DirectoryItem | undefined>();
  let selectedRoles = $state<string[]>([]);
  let selectedLevel = $state<"ordinary" | "admin">("ordinary");

  interface PassRow {
    id: string;
    label: string;
    expires: string;
    disabled: boolean;
    secret?: string;
  }

  let passes = $state<PassRow[]>([]);

  const manageableScopes = $derived(
    config.scopes.filter((scope) => scope.canManage || config.isAdmin),
  );
  const filteredScopes = $derived(
    manageableScopes.filter((scope) =>
      `${scope.label} ${scope.scope}`
        .toLowerCase()
        .includes(scopeFilter.toLowerCase()),
    ),
  );
  const currentScope = $derived(
    config.scopes.find(
      (scope) =>
        scope.scope === selectedScope && (scope.canManage || config.isAdmin),
    ),
  );
  function canEditGrantRow(row: Pick<GrantRow, "level" | "scope">): boolean {
    return (
      row.scope === selectedScope && (row.level !== "admin" || config.isAdmin)
    );
  }

  function keyOf(row: Pick<GrantRow, "subject" | "level" | "scope">): string {
    return `${row.level}:${row.scope}:${row.subject}`;
  }

  function subjectLabel(subject: string): string {
    return subjectDisplayName(
      { subject, name: subjectNames[subject] ?? subject },
      t,
    );
  }

  function errorText(cause: unknown): string {
    const code = cause instanceof Error ? cause.message : "";
    if (code === "forbidden") return t("forbidden");
    return code ? `${t("requestFailed")} (${code})` : t("requestFailed");
  }

  function roleLabel(scope: UiScope, role: string): string {
    return (
      scope.roles.find((candidate) => candidate.role === role)?.label ?? role
    );
  }

  function scopeLabel(scope: string): string {
    return (
      config.scopes.find((candidate) => candidate.scope === scope)?.label ??
      scope
    );
  }

  function roleAllowedForSubject(
    scope: UiScope,
    role: string,
    subject: string | undefined,
  ): boolean {
    const descriptor = scope.roles.find((candidate) => candidate.role === role);
    if (!descriptor) return false;
    if (subject === "device" || subject?.startsWith("device:")) {
      return descriptor.deviceAllowed;
    }
    return true;
  }

  function orderedRolesForSubject(scope: UiScope, subject?: string): string[] {
    return scope.orderedRoles.filter((role) =>
      roleAllowedForSubject(scope, role, subject),
    );
  }

  function flatRolesForSubject(scope: UiScope, subject?: string): string[] {
    return scope.flatRoles.filter((role) =>
      roleAllowedForSubject(scope, role, subject),
    );
  }

  function subjectMode(subject: string | undefined): "user" | "device" {
    return subject === "device" || subject?.startsWith("device:")
      ? "device"
      : "user";
  }

  function defaultRoles(scope: UiScope, subject?: string): string[] {
    const role =
      orderedRolesForSubject(scope, subject)[0] ??
      flatRolesForSubject(scope, subject)[0] ??
      "";
    return role ? [role] : [];
  }

  function chooseSubject(item: DirectoryItem | undefined) {
    selectedSubject = item;
    selectedRoles =
      item && currentScope ? defaultRoles(currentScope, item.subject) : [];
  }

  async function resolveNames(rows: GrantRow[]) {
    const missing = rows
      .map((row) => row.subject)
      .filter((subject) => !subjectNames[subject]);
    if (missing.length === 0) return;
    try {
      const response = await fetch(
        `/api/auth/directory?subjects=${encodeURIComponent(missing.join(","))}`,
        { cache: "no-store" },
      );
      if (!response.ok) return;
      const body = (await response.json()) as { items?: DirectoryItem[] };
      const next = { ...subjectNames };
      for (const item of body.items ?? []) next[item.subject] = item.name;
      subjectNames = next;
    } catch {
      // Subject IDs remain readable fallback labels.
    }
  }

  async function loadGrants(scope: string) {
    if (!scope) return;
    loadingGrants = true;
    error = "";
    try {
      const result = await authClient.listScopeGrants(scope);
      grants = result.grants;
      const edits: Record<string, string[]> = {};
      for (const row of grants) edits[keyOf(row)] = [...row.roles];
      roleEdits = edits;
      dirty = {};
      await resolveNames(grants);
    } catch (cause) {
      grants = [];
      error = errorText(cause);
    } finally {
      loadingGrants = false;
    }
  }

  async function saveGrant(row: GrantRow) {
    const key = keyOf(row);
    error = "";
    try {
      await authClient.setGrant({
        subject: row.subject,
        scope: row.scope,
        roles: roleEdits[key] ?? [],
        level: row.level,
      });
      notice = t("accessGranted");
      await loadGrants(selectedScope);
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function removeGrant(row: GrantRow) {
    error = "";
    try {
      await authClient.setGrant({
        subject: row.subject,
        scope: row.scope,
        roles: [],
        level: row.level,
      });
      notice = t("accessRemoved");
      await loadGrants(selectedScope);
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function addGrant(event: Event) {
    event.preventDefault();
    if (!selectedSubject || !currentScope) return;
    const roles = [...new Set(selectedRoles)].filter(Boolean);
    if (roles.length === 0) return;
    error = "";
    try {
      await authClient.setGrant({
        subject: selectedSubject.subject,
        scope: selectedScope,
        roles,
        level: selectedLevel,
      });
      selectedSubject = undefined;
      grantSubject = "";
      selectedRoles = [];
      await loadGrants(selectedScope);
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function loadPasses(scope: string) {
    try {
      passes = (await authClient.listPasses({ scope, limit: 100 })).items;
    } catch {
      passes = [];
    }
  }

  $effect(() => {
    if (selectedScope) {
      selectedRoles = currentScope
        ? defaultRoles(currentScope, selectedSubject?.subject)
        : [];
      void loadGrants(selectedScope);
      void loadPasses(selectedScope);
    }
  });
</script>

<div class="grid gap-5">
  {#if !selectedScope}
    <div class="flex items-center gap-3">
      <div
        class="rounded-xl bg-brand-100 p-2 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
      >
        <KeyRound size={22} aria-hidden="true" />
      </div>
      <div>
        <h1 class="text-2xl font-bold tracking-tight">{t("accessHome")}</h1>
        <p class="text-sm text-neutral-500 dark:text-neutral-400">
          {t("selectScope")}
        </p>
      </div>
    </div>

    <input
      class={inputClass}
      type="search"
      placeholder={t("searchScopes")}
      bind:value={scopeFilter}
    />
    {#if filteredScopes.length === 0}
      <Card>
        <p
          class="py-4 text-center text-sm text-neutral-500 dark:text-neutral-400"
        >
          {t("noScopes")}
        </p>
      </Card>
    {:else}
      <div class="grid gap-2">
        {#each filteredScopes as scope (scope.scope)}
          <a
            href={`/auth/access/${encodeURIComponent(scope.scope)}`}
            class="flex min-w-0 items-center gap-3 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm transition hover:border-brand-300 hover:bg-brand-50 dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-brand-800"
          >
            <span
              class="rounded-lg bg-brand-100 p-2 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
            >
              <KeyRound size={17} aria-hidden="true" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{scope.label}</span>
              <span
                class="block truncate text-xs text-neutral-500 dark:text-neutral-400"
              >
                {scope.scope}
              </span>
            </span>
          </a>
        {/each}
      </div>
    {/if}
  {:else}
    {#if error}<Alert variant="error">{error}</Alert>{/if}
    {#if notice}<Alert variant="success">{notice}</Alert>{/if}

    {#if !currentScope}
      <Card><p>{t("selectScope")}</p></Card>
    {:else}
      <div class="grid gap-4">
        <DetailHeader
          backHref="/auth/access"
          backLabel={t("backToList")}
          title={currentScope.label}
          subtitle={currentScope.scope}
        />

        <Card>
          <div class="grid gap-4">
            <h3 class="text-lg font-semibold">{t("addAccess")}</h3>
            <form class="grid gap-3" onsubmit={addGrant}>
              <div class="flex gap-2">
                <SubjectPicker
                  label={t("searchSubjects")}
                  scope={selectedScope}
                  bind:selectedSubject={grantSubject}
                  onSelect={chooseSubject}
                  {t}
                />
              </div>
              {#if selectedSubject}
                <div
                  class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
                >
                  <p class="font-medium">
                    {subjectDisplayName(selectedSubject, t)}
                  </p>
                  <ScopeRolesEditor
                    scope={currentScope}
                    roles={selectedRoles}
                    mode={subjectMode(selectedSubject.subject)}
                    idPrefix="new-access"
                    onRolesChange={(next) => (selectedRoles = next)}
                    {t}
                  />
                  {#if config.isAdmin}
                    <GrantLevelPicker bind:value={selectedLevel} {t} />
                  {/if}
                  <div>
                    <Button variant="primary" type="submit">
                      {t("addAccess")}
                    </Button>
                  </div>
                </div>
              {/if}
            </form>
          </div>
        </Card>

        <Card>
          <div class="grid gap-3">
            <h3 class="text-lg font-semibold">{t("whoHasAccess")}</h3>
            {#if loadingGrants}
              <p class="text-sm text-neutral-500 dark:text-neutral-400">
                {t("loading")}
              </p>
            {:else if grants.length === 0}
              <p class="text-sm text-neutral-500 dark:text-neutral-400">
                {t("noGrants")}
              </p>
            {:else}
              <div class="grid gap-3">
                {#each grants as row (keyOf(row))}
                  {const key = $derived(keyOf(row))}
                  <article
                    class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
                  >
                    <div
                      class="flex flex-wrap items-center justify-between gap-2"
                    >
                      <div class="min-w-0">
                        <p class="truncate font-medium">
                          {subjectLabel(row.subject)}
                        </p>
                      </div>
                      <div class="flex flex-wrap gap-1">
                        <Badge>
                          {row.level === "admin"
                            ? t("adminLevel")
                            : t("ordinary")}
                        </Badge>
                        {#if row.scope !== selectedScope}
                          <a
                            href={`/auth/access/${encodeURIComponent(row.scope)}`}
                            class="rounded-full underline decoration-neutral-400 underline-offset-2 hover:text-neutral-900 dark:hover:text-neutral-100"
                          >
                            <Badge>
                              {t("inheritedFromScope", {
                                scope: scopeLabel(row.scope),
                              })}
                            </Badge>
                          </a>
                        {/if}
                        {#if row.lockedRoles?.length}<Badge>
                            {t("inactiveByLock")}
                          </Badge>{/if}
                        {#if row.partiallyLockedRoles?.length}<Badge>
                            {t("partiallyInactiveByLock")}
                          </Badge>{/if}
                      </div>
                    </div>
                    {#if row.inheritedRoles?.length}
                      <p class="text-xs text-neutral-500 dark:text-neutral-400">
                        {t("inheritedAccess", {
                          roles: row.inheritedRoles
                            .map((role) => roleLabel(currentScope, role))
                            .join(", "),
                        })}
                      </p>
                    {/if}
                    <ScopeRolesEditor
                      scope={currentScope}
                      roles={roleEdits[key] ?? row.roles}
                      mode={subjectMode(row.subject)}
                      disabled={!canEditGrantRow(row)}
                      idPrefix={`access-${key}`}
                      lockedRoles={row.lockedRoles ?? []}
                      partiallyLockedRoles={row.partiallyLockedRoles ?? []}
                      onRolesChange={(next) => {
                        roleEdits[key] = next;
                        dirty[key] = true;
                      }}
                      {t}
                    />
                    {#if canEditGrantRow(row)}
                      <div class="flex flex-wrap gap-2">
                        {#if dirty[key]}
                          <Button
                            size="sm"
                            variant="primary"
                            onclick={() => void saveGrant(row)}
                          >
                            {t("save")}
                          </Button>
                        {/if}
                        <Button
                          size="sm"
                          variant="danger"
                          onclick={() => void removeGrant(row)}
                        >
                          {t("remove")}
                        </Button>
                      </div>
                    {/if}
                  </article>
                {/each}
              </div>
            {/if}
            <p class="text-xs text-neutral-500 dark:text-neutral-400">
              {t("inheritedNotice")}
            </p>
          </div>
        </Card>

        {#if currentScope.roles.some((role) => role.passAllowed)}
          <Card>
            <div class="grid gap-4">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h3 class="text-lg font-semibold">{t("temporaryAccess")}</h3>
                <LinkButton
                  size="sm"
                  variant="secondary"
                  href={`/auth/temporary-access?scope=${encodeURIComponent(selectedScope)}`}
                >
                  {t("createTemporaryAccess")}
                </LinkButton>
              </div>
              {#if passes.length === 0}
                <p class="text-sm text-neutral-500 dark:text-neutral-400">
                  {t("noTemporaryAccess")}
                </p>
              {:else}
                <ul class="grid gap-2">
                  {#each passes as pass (pass.id)}
                    <li>
                      <a
                        href={`/auth/temporary-access/${encodeURIComponent(pass.id)}`}
                        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 text-sm transition hover:border-brand-300 dark:border-neutral-700"
                      >
                        <div class="min-w-0">
                          <p class="truncate font-medium">{pass.label}</p>
                          <p
                            class="text-xs text-neutral-500 dark:text-neutral-400"
                          >
                            {t("expires")}: {pass.expires
                              ? formatAuthUiDate(pass.expires, locale)
                              : ""}
                          </p>
                        </div>
                        {#if pass.disabled}<Badge>{t("paused")}</Badge>{/if}
                      </a>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          </Card>
        {/if}
      </div>
    {/if}
  {/if}
</div>
