<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import {
    authClient,
    formatAuthUiDate,
    subjectDisplayName,
    type UiConfig,
    type UiScope,
  } from "./api";
  import ShareLink from "./ShareLink.svelte";
  import SubjectPicker from "./SubjectPicker.svelte";
  import AdminPanel from "./AdminPanel.svelte";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    config: UiConfig;
    query: Record<string, string>;
    locale: string;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  interface GrantRow {
    subject: string;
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

  let { config, query, locale, t }: Props = $props();

  const initialScope = () => query.scope ?? "";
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
  let selectedTier = $state("");
  let selectedFlat = $state<Record<string, boolean>>({});
  let selectedLevel = $state<"ordinary" | "admin">("ordinary");
  let advanced = $state(false);

  let locks = $state<
    Array<{ id: string; scope?: string; role?: string; subject?: string }>
  >([]);
  let lockScope = $state("");
  let lockRole = $state("");
  let lockSubject = $state("");
  let lockConfirming = $state(false);

  interface PassRow {
    id: string;
    label: string;
    expires: string;
    disabled: boolean;
    secret?: string;
  }

  let passes = $state<PassRow[]>([]);
  let passLabel = $state("");
  let passMinutes = $state(720);
  let passRole = $state("");
  let newPassLink = $state("");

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
  const lockScopeOptions = $derived.by(() => {
    const exact = config.scopes.map((scope) => ({
      value: scope.scope,
      label: scope.label,
    }));
    const families = [
      ...new Set(
        config.scopes
          .map((scope) => scope.scope.split(":", 1)[0])
          .filter(
            (family) => family && family !== "server" && family !== "auth",
          )
          .map((family) => `${family}:`),
      ),
    ].map((family) => ({
      value: family,
      label: t("allScopesLike", { scope: family }),
    }));
    return [...exact, ...families];
  });
  const lockRoleOptions = $derived.by(() => {
    const matching = lockScope
      ? config.scopes.filter((scope) =>
          lockScope.endsWith(":")
            ? scope.scope.startsWith(lockScope)
            : scope.scope === lockScope,
        )
      : config.scopes;
    const roles: Array<{ value: string; label: string }> = [];
    for (const scope of matching) {
      for (const role of scope.roles) {
        if (!roles.some((candidate) => candidate.value === role.role)) {
          roles.push({ value: role.role, label: role.label });
        }
      }
    }
    return roles;
  });

  const lockIsGlobal = $derived(!lockScope && !lockRole && !lockSubject);

  function canEditGrantRow(row: Pick<GrantRow, "level">): boolean {
    return row.level !== "admin" || config.isAdmin;
  }

  function keyOf(row: Pick<GrantRow, "subject" | "level">): string {
    return `${row.level}:${row.subject}`;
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

  function lockScopeLabel(scope: string | undefined): string {
    if (!scope) return t("anyScope");
    return (
      lockScopeOptions.find((option) => option.value === scope)?.label ?? scope
    );
  }

  function lockRoleLabel(role: string | undefined): string {
    if (!role) return t("anyRole");
    return (
      lockRoleOptions.find((option) => option.value === role)?.label ?? role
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

  function defaultTier(scope: UiScope): string {
    return scope.orderedRoles[0] ?? scope.roles[0]?.role ?? "";
  }

  function defaultPassRole(scope: UiScope): string {
    return (
      scope.orderedRoles.find(
        (role) =>
          scope.roles.find((candidate) => candidate.role === role)?.passAllowed,
      ) ?? ""
    );
  }

  $effect(() => {
    if (!currentScope) return;
    if (!selectedTier || !currentScope.orderedRoles.includes(selectedTier)) {
      selectedTier = defaultTier(currentScope);
    }
    if (!passRole) passRole = defaultPassRole(currentScope);
  });

  $effect(() => {
    if (!currentScope || !selectedSubject) return;
    const allowed = orderedRolesForSubject(
      currentScope,
      selectedSubject?.subject,
    );
    if (!allowed.includes(selectedTier)) selectedTier = allowed[0] ?? "";
  });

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

  async function loadLocks() {
    if (!config.isAdmin) return;
    try {
      locks = (await authClient.listLocks()).locks;
      const lockSubjects = locks
        .map((lock) => lock.subject)
        .filter((subject): subject is string => Boolean(subject));
      if (lockSubjects.length > 0) {
        const response = await fetch(
          `/api/auth/directory?subjects=${encodeURIComponent(lockSubjects.join(","))}`,
          { cache: "no-store" },
        );
        if (response.ok) {
          const body = (await response.json()) as { items?: DirectoryItem[] };
          const next = { ...subjectNames };
          for (const item of body.items ?? []) next[item.subject] = item.name;
          subjectNames = next;
        }
      }
    } catch {
      locks = [];
    }
  }

  function chooseScope(scope: string) {
    selectedScope = scope;
    const descriptor = config.scopes.find(
      (candidate) => candidate.scope === scope,
    );
    if (descriptor) {
      selectedTier = defaultTier(descriptor);
      passRole = defaultPassRole(descriptor);
    }
    const url = new URL(window.location.href);
    url.searchParams.set("scope", scope);
    window.history.replaceState(null, "", url);
    void loadGrants(scope);
  }

  function orderedRoleFor(key: string): string {
    if (!currentScope) return "";
    const roles = roleEdits[key] ?? [];
    return (
      [...currentScope.orderedRoles]
        .reverse()
        .find((role) => roles.includes(role)) ??
      currentScope.orderedRoles[0] ??
      ""
    );
  }

  function setOrderedRole(key: string, tier: string) {
    if (!currentScope) return;
    const flat = (roleEdits[key] ?? []).filter((role) =>
      currentScope.flatRoles.includes(role),
    );
    roleEdits[key] = [tier, ...flat];
    dirty[key] = true;
  }

  function toggleFlatRole(key: string, role: string) {
    if (!currentScope) return;
    const ordered = (roleEdits[key] ?? []).filter((candidate) =>
      currentScope.orderedRoles.includes(candidate),
    );
    const flat = (roleEdits[key] ?? []).filter((candidate) =>
      currentScope.flatRoles.includes(candidate),
    );
    const nextFlat = flat.includes(role)
      ? flat.filter((candidate) => candidate !== role)
      : [...flat, role];
    roleEdits[key] = [...ordered, ...nextFlat];
    dirty[key] = true;
  }

  async function saveGrant(row: GrantRow) {
    const key = keyOf(row);
    error = "";
    try {
      await authClient.setGrant({
        subject: row.subject,
        scope: selectedScope,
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
        scope: selectedScope,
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
    const roles: string[] = [];
    if (selectedTier) roles.push(selectedTier);
    if (advanced) {
      for (const role of flatRolesForSubject(
        currentScope,
        selectedSubject?.subject,
      )) {
        if (selectedFlat[role] && !roles.includes(role)) roles.push(role);
      }
    }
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
      selectedFlat = {};
      await loadGrants(selectedScope);
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function addLock(event: Event) {
    event.preventDefault();
    error = "";
    if (lockIsGlobal && !lockConfirming) {
      lockConfirming = true;
      return;
    }
    try {
      await authClient.createLock({
        ...(lockScope.trim() ? { scope: lockScope.trim() } : {}),
        ...(lockRole.trim() ? { role: lockRole.trim() } : {}),
        ...(lockSubject.trim() ? { subject: lockSubject.trim() } : {}),
      });
      lockScope = "";
      lockRole = "";
      lockSubject = "";
      lockConfirming = false;
      await loadLocks();
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function removeLock(id: string) {
    try {
      await authClient.deleteLock(id);
      await loadLocks();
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

  async function createScopedPass(event: Event) {
    event.preventDefault();
    if (!currentScope || !passRole) return;
    error = "";
    newPassLink = "";
    try {
      const body = await authClient.createPass({
        label: passLabel.trim() || currentScope.label,
        expiresInMinutes: passMinutes,
        grants: [{ scope: selectedScope, roles: [passRole] }],
      });
      newPassLink = `${window.location.origin}/auth/join?p=${encodeURIComponent(body.pass.secret ?? "")}`;
      passLabel = "";
      await loadPasses(selectedScope);
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function setPassDisabled(row: PassRow, disabled: boolean) {
    try {
      await authClient.updatePass(row.id, { disabled });
      await loadPasses(selectedScope);
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function deletePass(row: PassRow) {
    try {
      await authClient.deletePass(row.id);
      await loadPasses(selectedScope);
    } catch (cause) {
      error = errorText(cause);
    }
  }

  $effect(() => {
    if (selectedScope) {
      selectedTier = currentScope ? defaultTier(currentScope) : "";
      passRole =
        currentScope?.orderedRoles.find(
          (role) =>
            currentScope.roles.find((candidate) => candidate.role === role)
              ?.passAllowed,
        ) ??
        currentScope?.roles.find((role) => role.passAllowed)?.role ??
        "";
      void loadGrants(selectedScope);
      void loadPasses(selectedScope);
    }
    void loadLocks();
  });
</script>

<div class="grid gap-5">
  <div>
    <h1 class="text-2xl font-semibold">{t("accessHome")}</h1>
    <p class="text-sm text-neutral-600 dark:text-neutral-300">
      {t("selectScope")}
    </p>
  </div>

  {#if error}<Alert variant="error">{error}</Alert>{/if}
  {#if notice}<Alert variant="success">{notice}</Alert>{/if}

  <div class="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
    <aside class="grid content-start gap-3">
      <input
        class={inputClass}
        type="search"
        placeholder={t("searchScopes")}
        bind:value={scopeFilter}
      />
      {#if filteredScopes.length === 0}
        <p class="text-sm text-neutral-500">{t("noScopes")}</p>
      {:else}
        <div class="grid gap-1">
          {#each filteredScopes as scope (scope.scope)}
            <button
              type="button"
              class={`rounded-lg px-3 py-2 text-left text-sm ${scope.scope === selectedScope ? "bg-brand-100 font-semibold text-brand-900 dark:bg-brand-950 dark:text-brand-100" : "hover:bg-neutral-100 dark:hover:bg-neutral-800"}`}
              onclick={() => chooseScope(scope.scope)}
            >
              <span class="block truncate" title={scope.scope}>
                {scope.label}
              </span>
            </button>
          {/each}
        </div>
      {/if}
    </aside>

    <section class="min-w-0">
      {#if !currentScope}
        <Card><p>{t("selectScope")}</p></Card>
      {:else}
        <div class="grid gap-4">
          <div>
            <h2 class="text-xl font-semibold">{currentScope.label}</h2>
          </div>

          <Card>
            <div class="grid gap-4">
              <h3 class="text-lg font-semibold">{t("addAccess")}</h3>
              <form class="grid gap-3" onsubmit={addGrant}>
                <div class="flex gap-2">
                  <SubjectPicker
                    label={t("searchSubjects")}
                    scope={selectedScope}
                    bind:selectedSubject={grantSubject}
                    onSelect={(item) => (selectedSubject = item)}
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
                    {#if currentScope.orderedRoles.length > 0}
                      <Field label={t("accessLevel")}>
                        <div class="flex flex-wrap gap-2">
                          {#each orderedRolesForSubject(currentScope, selectedSubject?.subject) as role (role)}
                            <label
                              class="rounded-lg border px-3 py-2 text-sm {selectedTier ===
                              role
                                ? 'border-brand-500 bg-brand-50 dark:bg-brand-950'
                                : 'border-neutral-200 dark:border-neutral-700'}"
                            >
                              <input
                                class="sr-only"
                                aria-label={roleLabel(currentScope, role)}
                                type="radio"
                                name="access-tier"
                                value={role}
                                bind:group={selectedTier}
                              />
                              {roleLabel(currentScope, role)}
                            </label>
                          {/each}
                        </div>
                      </Field>
                    {/if}
                    {#if flatRolesForSubject(currentScope, selectedSubject?.subject).length > 0}
                      <button
                        type="button"
                        class="text-left text-sm font-medium text-brand-700 underline dark:text-brand-300"
                        onclick={() => (advanced = !advanced)}
                      >
                        {advanced ? t("hideAdvanced") : t("showAdvanced")}
                      </button>
                      {#if advanced}
                        <div class="flex flex-wrap gap-3">
                          {#each flatRolesForSubject(currentScope, selectedSubject?.subject) as role (role)}
                            <label class="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                bind:checked={selectedFlat[role]}
                              />
                              <span>
                                {roleLabel(currentScope, role)}
                                {#if currentScope.roles.find((candidate) => candidate.role === role)?.implies?.length}
                                  <span class="block text-xs text-neutral-500">
                                    {t("includesRoles", {
                                      roles:
                                        currentScope.roles
                                          .find(
                                            (candidate) =>
                                              candidate.role === role,
                                          )
                                          ?.implies?.join(", ") ?? "",
                                    })}
                                  </span>
                                {/if}
                              </span>
                            </label>
                          {/each}
                        </div>
                      {/if}
                    {/if}
                    {#if config.isAdmin}
                      <Field label={t("level")}>
                        <select class={inputClass} bind:value={selectedLevel}>
                          <option value="ordinary">{t("ordinary")}</option>
                          <option value="admin">{t("adminLevel")}</option>
                        </select>
                      </Field>
                    {/if}
                    <Button variant="primary" type="submit">
                      {t("addAccess")}
                    </Button>
                  </div>
                {/if}
              </form>
            </div>
          </Card>

          <Card>
            <div class="grid gap-3">
              <h3 class="text-lg font-semibold">{t("whoHasAccess")}</h3>
              {#if loadingGrants}
                <p class="text-sm text-neutral-500">{t("loading")}</p>
              {:else if grants.length === 0}
                <p class="text-sm text-neutral-500">{t("noGrants")}</p>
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
                          {#if row.lockedRoles?.length}<Badge>
                              {t("inactiveByLock")}
                            </Badge>{/if}
                          {#if row.partiallyLockedRoles?.length}<Badge>
                              {t("partiallyInactiveByLock")}
                            </Badge>{/if}
                        </div>
                      </div>
                      {#if row.inheritedRoles?.length}
                        <p class="text-xs text-neutral-500">
                          {t("inheritedAccess", {
                            roles: row.inheritedRoles
                              .map((role) => roleLabel(currentScope, role))
                              .join(", "),
                          })}
                        </p>
                      {/if}
                      {#if currentScope.orderedRoles.length > 0}
                        <div class="flex flex-wrap gap-2">
                          {#each orderedRolesForSubject(currentScope, row.subject) as role (role)}
                            {const descriptor = $derived(
                              currentScope.roles.find(
                                (candidate) => candidate.role === role,
                              ),
                            )}
                            <label
                              class={`rounded-lg border px-3 py-2 text-sm ${orderedRoleFor(key) === role ? "border-brand-500 bg-brand-50 dark:bg-brand-950" : "border-neutral-200 dark:border-neutral-700"} ${row.lockedRoles?.includes(role) ? "opacity-55 line-through" : row.partiallyLockedRoles?.includes(role) ? "opacity-75" : ""}`}
                            >
                              <input
                                class="sr-only"
                                aria-label={descriptor?.label ?? role}
                                type="radio"
                                name={`grant-tier-${key}`}
                                value={role}
                                disabled={!canEditGrantRow(row)}
                                checked={orderedRoleFor(key) === role}
                                onchange={() => setOrderedRole(key, role)}
                              />
                              {descriptor?.label ?? role}
                            </label>
                          {/each}
                        </div>
                      {/if}
                      {#if currentScope.flatRoles.length > 0}
                        <details class="text-sm">
                          <summary
                            class="cursor-pointer font-medium text-brand-700 dark:text-brand-300"
                          >
                            {t("showAdvanced")}
                          </summary>
                          <div class="mt-2 flex flex-wrap gap-3">
                            {#each flatRolesForSubject(currentScope, row.subject) as role (role)}
                              {const descriptor = $derived(
                                currentScope.roles.find(
                                  (candidate) => candidate.role === role,
                                ),
                              )}
                              <label
                                class={`flex items-center gap-2 text-sm ${row.lockedRoles?.includes(role) ? "opacity-55 line-through" : row.partiallyLockedRoles?.includes(role) ? "opacity-75" : ""}`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={!canEditGrantRow(row)}
                                  checked={(roleEdits[key] ?? []).includes(
                                    role,
                                  )}
                                  onchange={() => toggleFlatRole(key, role)}
                                />
                                <span>
                                  {descriptor?.label ?? role}
                                  {#if descriptor?.implies?.length}
                                    <span
                                      class="block text-xs text-neutral-500"
                                    >
                                      {t("includesRoles", {
                                        roles: descriptor.implies.join(", "),
                                      })}
                                    </span>
                                  {/if}
                                </span>
                              </label>
                            {/each}
                          </div>
                        </details>
                      {/if}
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
              <p class="text-xs text-neutral-500">{t("inheritedNotice")}</p>
            </div>
          </Card>

          {#if currentScope.roles.some((role) => role.passAllowed)}
            <Card>
              <div class="grid gap-4">
                <h3 class="text-lg font-semibold">{t("guestPasses")}</h3>
                <form class="grid gap-3" onsubmit={createScopedPass}>
                  <div
                    class="grid gap-3 md:grid-cols-[minmax(0,1fr)_10rem_10rem_auto]"
                  >
                    <Field label={t("passLabel")}>
                      <input class={inputClass} bind:value={passLabel} />
                    </Field>
                    <Field label={t("accessLevel")}>
                      <select class={inputClass} bind:value={passRole}>
                        {#each currentScope.orderedRoles.filter((role) => currentScope.roles.find((candidate) => candidate.role === role)?.passAllowed) as role (role)}
                          <option value={role}>
                            {roleLabel(currentScope, role)}
                          </option>
                        {/each}
                      </select>
                    </Field>
                    <Field label={t("expiresInMinutes")}>
                      <input
                        class={inputClass}
                        type="number"
                        min="1"
                        bind:value={passMinutes}
                      />
                    </Field>
                    <div class="flex items-end">
                      <Button variant="secondary" type="submit">
                        {t("createPass")}
                      </Button>
                    </div>
                  </div>
                </form>
                {#if newPassLink}
                  <div class="grid gap-2">
                    <p class="text-sm font-medium">{t("passCreatedCopyNow")}</p>
                    <ShareLink
                      value={newPassLink}
                      {t}
                      onCopied={() => (notice = t("copied"))}
                      onCopyFailed={() => (error = t("copyFailed"))}
                    />
                  </div>
                {/if}
                {#if passes.length === 0}
                  <p class="text-sm text-neutral-500">{t("noGuestPasses")}</p>
                {:else}
                  <ul class="grid gap-2">
                    {#each passes as pass (pass.id)}
                      <li
                        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-700"
                      >
                        <div class="min-w-0">
                          <p class="truncate font-medium">{pass.label}</p>
                          <p class="text-xs text-neutral-500">
                            {t("expires")}: {pass.expires
                              ? formatAuthUiDate(pass.expires, locale)
                              : ""}
                          </p>
                          {#if pass.disabled}<Badge>{t("paused")}</Badge>{/if}
                        </div>
                        <div class="flex gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            onclick={() =>
                              void setPassDisabled(pass, !pass.disabled)}
                          >
                            {pass.disabled ? t("resume") : t("pause")}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onclick={() => void deletePass(pass)}
                          >
                            {t("revoke")}
                          </Button>
                        </div>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
            </Card>
          {/if}
        </div>
      {/if}
    </section>
  </div>

  {#if config.isAdmin}
    {#if !selectedScope}<AdminPanel {config} {locale} {t} />{/if}

    <Card>
      <div class="grid gap-4">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-lg font-semibold">{t("locks")}</h2>
        </div>
        {#if locks.length === 0}
          <p class="text-sm text-neutral-500">{t("noLocks")}</p>
        {:else}
          <ul class="grid gap-2">
            {#each locks as lock (lock.id)}
              <li
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-700"
              >
                <span>
                  {#if !lock.scope && !lock.role && !lock.subject}
                    {t("globalLockdown")}
                  {:else}
                    {lockScopeLabel(lock.scope)} · {lockRoleLabel(lock.role)} · {lock.subject
                      ? subjectLabel(lock.subject)
                      : t("anySubject")}
                  {/if}
                </span>
                <Button
                  size="sm"
                  variant="danger"
                  onclick={() => void removeLock(lock.id)}
                >
                  {t("remove")}
                </Button>
              </li>
            {/each}
          </ul>
        {/if}
        <form
          class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
          onsubmit={addLock}
        >
          <h3 class="font-medium">{t("addLock")}</h3>
          <div class="grid gap-3 md:grid-cols-3">
            <Field label={`${t("scope")} (${t("optional")})`}>
              <select class={inputClass} bind:value={lockScope}>
                <option value="">{t("anyScope")}</option>
                {#each lockScopeOptions as option (option.value)}
                  <option value={option.value}>{option.label}</option>
                {/each}
              </select>
            </Field>
            <Field label={`${t("role")} (${t("optional")})`}>
              <select class={inputClass} bind:value={lockRole}>
                <option value="">{t("anyRole")}</option>
                {#each lockRoleOptions as option (option.value)}
                  <option value={option.value}>{option.label}</option>
                {/each}
              </select>
            </Field>
            <Field label={`${t("subject")} (${t("optional")})`}>
              <SubjectPicker
                label={t("anySubject")}
                bind:selectedSubject={lockSubject}
                onSelect={() => undefined}
                {t}
              />
            </Field>
          </div>
          {#if lockConfirming}
            <Alert variant="error">{t("globalLockdownWarning")}</Alert>
            <div class="flex gap-2">
              <Button variant="danger" type="submit">
                {t("createGlobalLockdown")}
              </Button>
              <Button
                variant="secondary"
                type="button"
                onclick={() => (lockConfirming = false)}
              >
                {t("cancel")}
              </Button>
            </div>
          {:else}
            <div>
              <Button variant="secondary" type="submit">
                {lockIsGlobal ? t("createGlobalLockdown") : t("addLock")}
              </Button>
            </div>
          {/if}
        </form>
      </div>
    </Card>
  {/if}
</div>
