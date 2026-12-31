<script lang="ts">
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import SearchCombobox, {
    type SearchComboboxItem,
  } from "@musicociel/ui/SearchCombobox.svelte";
  import type { UiConfig, UiScope } from "./api";
  import type { AuthUiMessages } from "./messages";
  import ScopeRolesEditor from "./ScopeRolesEditor.svelte";

  interface GrantValue {
    scope: string;
    roles: string[];
  }

  interface Props {
    config: UiConfig;
    grants?: GrantValue[];
    mode?: "user" | "device" | "pass" | "invite";
    disabled?: boolean;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let {
    config,
    grants = $bindable([]),
    mode = "user",
    disabled = false,
    t,
  }: Props = $props();

  function scopeOf(id: string): UiScope | undefined {
    return config.scopes.find((scope) => scope.scope === id);
  }

  function descriptor(scope: UiScope, role: string) {
    return scope.roles.find((candidate) => candidate.role === role);
  }

  function roleAllowed(scope: UiScope, role: string): boolean {
    const item = descriptor(scope, role);
    if (!item) return false;
    if (mode === "pass") return item.passAllowed;
    if (mode === "device") return item.deviceAllowed;
    return true;
  }

  function orderedRoles(scope: UiScope): string[] {
    return scope.orderedRoles.filter((role) => roleAllowed(scope, role));
  }

  function flatRoles(scope: UiScope): string[] {
    return scope.flatRoles.filter((role) => roleAllowed(scope, role));
  }

  function hasUsableRoles(scope: UiScope): boolean {
    return orderedRoles(scope).length > 0 || flatRoles(scope).length > 0;
  }

  function upsert(scopeId: string, roles: string[]) {
    const clean = [...new Set(roles)].filter(Boolean);
    const existing = grants.findIndex((grant) => grant.scope === scopeId);
    if (clean.length === 0) {
      grants = grants.filter((grant) => grant.scope !== scopeId);
    } else if (existing >= 0) {
      grants = grants.map((grant) =>
        grant.scope === scopeId ? { ...grant, roles: clean } : grant,
      );
    } else {
      grants = [...grants, { scope: scopeId, roles: clean }];
    }
  }

  function chooseScope(scope: UiScope) {
    const role = orderedRoles(scope)[0] ?? flatRoles(scope)[0] ?? "";
    if (!role) return;
    upsert(scope.scope, [role]);
  }

  function searchScopes(text: string): Promise<SearchComboboxItem[]> {
    const needle = text.trim().toLowerCase();
    return Promise.resolve(
      config.scopes
        .filter(
          (scope) =>
            !grants.some((grant) => grant.scope === scope.scope) &&
            hasUsableRoles(scope) &&
            `${scope.label} ${scope.scope}`.toLowerCase().includes(needle),
        )
        .slice(0, 8)
        .map((scope) => ({
          key: scope.scope,
          label: scope.label,
          detail: scope.label === scope.scope ? undefined : scope.scope,
        })),
    );
  }

  function pickScope(item: SearchComboboxItem) {
    const scope = scopeOf(item.key);
    if (scope) chooseScope(scope);
  }
</script>

<div class="grid min-w-0 gap-3">
  {#if grants.length === 0}
    <p class="text-sm text-neutral-500 dark:text-neutral-400">
      {t("noGrants")}
    </p>
  {:else}
    <div class="grid min-w-0 gap-2">
      {#each grants as grant (grant.scope)}
        {const scope = $derived(scopeOf(grant.scope))}
        <section
          class="grid min-w-0 gap-3 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div
            class="flex w-full min-w-0 flex-wrap items-start justify-between gap-2"
          >
            <div class="min-w-0 flex-1">
              <h4 class="truncate text-sm font-semibold">
                {scope?.label ?? grant.scope}
              </h4>
              {#if scope?.scope !== scope?.label}
                <p
                  class="truncate text-xs text-neutral-500 dark:text-neutral-400"
                >
                  {grant.scope}
                </p>
              {/if}
            </div>
            <Button
              size="sm"
              variant="ghost"
              {disabled}
              onclick={() => upsert(grant.scope, [])}
            >
              {t("remove")}
            </Button>
          </div>
          {#if scope}
            <ScopeRolesEditor
              {scope}
              roles={grant.roles}
              {mode}
              {disabled}
              idPrefix={`grant-editor-${grant.scope}`}
              onRolesChange={(next) => upsert(grant.scope, next)}
              {t}
            />
          {:else}
            <Badge>{grant.roles.join(", ")}</Badge>
          {/if}
        </section>
      {/each}
    </div>
  {/if}

  <SearchCombobox
    label={t("searchScopes")}
    loadingLabel={t("loading")}
    noResultsLabel={t("noResults")}
    search={searchScopes}
    onPick={pickScope}
    clearOnPick
  />
</div>
