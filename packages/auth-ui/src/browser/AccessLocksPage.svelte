<script lang="ts">
  import Alert from "@musicociel/ui/Alert.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import Card from "@musicociel/ui/Card.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { Lock } from "@lucide/svelte";
  import { authClient, subjectDisplayName, type UiConfig } from "./api";
  import SubjectPicker from "./SubjectPicker.svelte";
  import SearchCombobox, {
    type SearchComboboxItem,
  } from "@musicociel/ui/SearchCombobox.svelte";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    config: UiConfig;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  interface DirectoryItem {
    subject: string;
    kind: string;
    name: string;
    detail?: string;
  }

  let { config, t }: Props = $props();

  let locks = $state<
    Array<{ id: string; scope?: string; role?: string; subject?: string }>
  >([]);
  let subjectNames = $state<Record<string, string>>({});
  let lockScope = $state("");
  let lockRole = $state("");
  let lockSubject = $state("");
  let lockScopeQuery = $state("");
  let lockRoleQuery = $state("");
  let lockConfirming = $state(false);
  let error = $state("");

  const lockScopeOptions = $derived.by(() => {
    const exact = config.scopes.map((scope) => ({
      value: scope.scope,
      label: scope.label,
    }));
    const exactValues = new Set(exact.map((option) => option.value));
    const families = [
      ...new Set(
        config.scopes
          .map((scope) => scope.scope.split(":", 1)[0])
          .filter(
            (family) => family && family !== "server" && family !== "auth",
          )
          .map((family) => `${family}:`),
      ),
    ]
      .filter((family) => !exactValues.has(family))
      .map((family) => ({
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

  $effect(() => {
    if (lockRole && !lockRoleOptions.some((role) => role.value === lockRole)) {
      lockRole = "";
      lockRoleQuery = "";
    }
  });

  function subjectLabel(subject: string): string {
    return subjectDisplayName(
      { subject, name: subjectNames[subject] ?? subject },
      t,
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

  function optionMatches(label: string, query: string): boolean {
    return label.toLowerCase().includes(query.trim().toLowerCase());
  }

  function scopeItems(text: string): Promise<SearchComboboxItem[]> {
    const items = [
      { key: "", label: t("anyScope") },
      ...lockScopeOptions.map((option) => ({
        key: option.value,
        label: option.label,
      })),
    ].filter((option) => optionMatches(option.label, text));
    return Promise.resolve(items.slice(0, 8));
  }

  function roleItems(text: string): Promise<SearchComboboxItem[]> {
    const items = [
      { key: "", label: t("anyRole") },
      ...lockRoleOptions.map((option) => ({
        key: option.value,
        label: option.label,
      })),
    ].filter((option) => optionMatches(option.label, text));
    return Promise.resolve(items.slice(0, 8));
  }

  function errorText(cause: unknown): string {
    const code = cause instanceof Error ? cause.message : "";
    if (code === "forbidden") return t("forbidden");
    return code ? `${t("requestFailed")} (${code})` : t("requestFailed");
  }

  async function loadLocks() {
    try {
      locks = (await authClient.listLocks()).locks;
      const missing = locks
        .map((lock) => lock.subject)
        .filter(
          (subject): subject is string =>
            typeof subject === "string" && !subjectNames[subject],
        );
      if (missing.length > 0) {
        const response = await fetch(
          `/api/auth/directory?subjects=${encodeURIComponent(missing.join(","))}`,
          { cache: "no-store" },
        );
        if (response.ok) {
          const body = (await response.json()) as { items?: DirectoryItem[] };
          const next = { ...subjectNames };
          for (const item of body.items ?? []) next[item.subject] = item.name;
          subjectNames = next;
        }
      }
    } catch (cause) {
      locks = [];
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
      lockScopeQuery = "";
      lockRoleQuery = "";
      lockConfirming = false;
      await loadLocks();
    } catch (cause) {
      error = errorText(cause);
    }
  }

  async function removeLock(id: string) {
    error = "";
    try {
      await authClient.deleteLock(id);
      await loadLocks();
    } catch (cause) {
      error = errorText(cause);
    }
  }

  void loadLocks();
</script>

<div class="grid gap-4">
  <div class="flex items-center gap-3">
    <div
      class="rounded-xl bg-brand-100 p-2 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
    >
      <Lock size={22} aria-hidden="true" />
    </div>
    <div>
      <h1 class="text-2xl font-bold tracking-tight">{t("locks")}</h1>
      <p class="text-sm text-neutral-500 dark:text-neutral-400">
        {locks.length === 1
          ? t("lockCountOne")
          : t("lockCountMany", { count: locks.length })}
      </p>
    </div>
  </div>

  {#if error}<Alert variant="error">{error}</Alert>{/if}

  <Card>
    <div class="grid gap-4">
      {#if locks.length === 0}
        <p class="text-sm text-neutral-500 dark:text-neutral-400">
          {t("noLocks")}
        </p>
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
        <h2 class="font-medium">{t("addLock")}</h2>
        <div class="grid gap-3 md:grid-cols-3">
          <Field label={`${t("scope")} (${t("optional")})`}>
            <SearchCombobox
              label={t("anyScope")}
              loadingLabel={t("loading")}
              noResultsLabel={t("noResults")}
              search={scopeItems}
              bind:query={lockScopeQuery}
              onPick={(item) => (lockScope = item.key)}
              onQueryChange={() => (lockScope = "")}
            />
          </Field>
          <Field label={`${t("role")} (${t("optional")})`}>
            <SearchCombobox
              label={t("anyRole")}
              loadingLabel={t("loading")}
              noResultsLabel={t("noResults")}
              search={roleItems}
              bind:query={lockRoleQuery}
              onPick={(item) => (lockRole = item.key)}
              onQueryChange={() => (lockRole = "")}
            />
          </Field>
          <Field label={`${t("subject")} (${t("optional")})`}>
            <SubjectPicker
              label={t("anySubject")}
              kind="user,group,device,anonymous,pass"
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
</div>
