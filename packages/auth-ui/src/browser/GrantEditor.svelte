<script lang="ts">
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import type { UiConfig, UiScope } from "./api";
  import type { AuthUiMessages } from "./messages";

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

  let query = $state("");
  let open = $state(false);
  let activeScopeIndex = $state(-1);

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

  const availableScopes = $derived(
    !query.trim()
      ? []
      : config.scopes.filter(
          (scope) =>
            !grants.some((grant) => grant.scope === scope.scope) &&
            hasUsableRoles(scope) &&
            `${scope.label} ${scope.scope}`
              .toLowerCase()
              .includes(query.trim().toLowerCase()),
        ),
  );

  function roleLabel(scope: UiScope | undefined, role: string): string {
    return (
      scope?.roles.find((candidate) => candidate.role === role)?.label ?? role
    );
  }

  function roleHint(scope: UiScope | undefined, role: string): string {
    const item = scope?.roles.find((candidate) => candidate.role === role);
    if (!item?.implies?.length) return "";
    return t("includesRoles", {
      roles: item.implies
        .map((implied) => roleLabel(scope, implied))
        .join(", "),
    });
  }

  function selectedOrdered(scope: UiScope, grant: GrantValue): string {
    return (
      [...scope.orderedRoles]
        .reverse()
        .find((role) => grant.roles.includes(role)) ?? ""
    );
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
    query = "";
    open = false;
    activeScopeIndex = -1;
  }

  function scopeKeydown(event: KeyboardEvent) {
    const options = availableScopes.slice(0, 8);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!query.trim()) return;
      open = true;
      if (options.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      activeScopeIndex =
        activeScopeIndex < 0
          ? delta === 1
            ? 0
            : options.length - 1
          : (activeScopeIndex + delta + options.length) % options.length;
    } else if (event.key === "Enter" && open && options.length > 0) {
      event.preventDefault();
      chooseScope(options[activeScopeIndex] ?? options[0]!);
    } else if (event.key === "Escape") {
      open = false;
      activeScopeIndex = -1;
    }
  }

  function chooseOrdered(scope: UiScope, grant: GrantValue, tier: string) {
    const flat = grant.roles.filter((role) => scope.flatRoles.includes(role));
    upsert(scope.scope, [tier, ...flat]);
  }

  function toggleFlat(scope: UiScope, grant: GrantValue, role: string) {
    const ordered = grant.roles.filter((candidate) =>
      scope.orderedRoles.includes(candidate),
    );
    const flat = grant.roles.filter((candidate) =>
      scope.flatRoles.includes(candidate),
    );
    const nextFlat = flat.includes(role)
      ? flat.filter((candidate) => candidate !== role)
      : [...flat, role];
    upsert(scope.scope, [...ordered, ...nextFlat]);
  }
</script>

<div class="grid gap-3">
  {#if grants.length === 0}
    <p class="text-sm text-neutral-500 dark:text-neutral-400">
      {t("noGrants")}
    </p>
  {:else}
    <div class="grid gap-2">
      {#each grants as grant (grant.scope)}
        {const scope = $derived(scopeOf(grant.scope))}
        <section
          class="grid gap-3 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0">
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
            {const ordered = $derived(orderedRoles(scope))}
            {const flat = $derived(flatRoles(scope))}
            {#if ordered.length > 0}
              <div class="grid gap-1.5">
                <span
                  class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
                >
                  {t("accessLevel")}
                </span>
                <div class="flex flex-wrap gap-1.5" role="radiogroup">
                  {#each ordered as role (role)}
                    {const checked = $derived(
                      selectedOrdered(scope, grant) === role,
                    )}
                    <label
                      class={`cursor-pointer rounded-full border px-3 py-1.5 text-xs font-medium ${
                        checked
                          ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
                          : "border-neutral-200 text-neutral-700 hover:border-brand-300 dark:border-neutral-700 dark:text-neutral-200"
                      } ${disabled ? "opacity-60" : ""}`}
                      title={roleHint(scope, role)}
                    >
                      <input
                        class="sr-only"
                        type="radio"
                        name={`grant-editor-${grant.scope}`}
                        {checked}
                        {disabled}
                        onchange={() => chooseOrdered(scope, grant, role)}
                      />
                      {roleLabel(scope, role)}
                    </label>
                  {/each}
                </div>
              </div>
            {/if}
            {#if flat.length > 0}
              <div class="flex flex-wrap gap-1.5">
                {#each flat as role (role)}
                  {const checked = $derived(grant.roles.includes(role))}
                  <label
                    class={`cursor-pointer rounded-full border px-3 py-1.5 text-xs font-medium ${
                      checked
                        ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-100"
                        : "border-neutral-200 text-neutral-700 hover:border-brand-300 dark:border-neutral-700 dark:text-neutral-200"
                    } ${disabled ? "opacity-60" : ""}`}
                  >
                    <input
                      class="sr-only"
                      type="checkbox"
                      {checked}
                      {disabled}
                      onchange={() => toggleFlat(scope, grant, role)}
                    />
                    {roleLabel(scope, role)}
                  </label>
                {/each}
              </div>
            {/if}
          {:else}
            <Badge>{grant.roles.join(", ")}</Badge>
          {/if}
        </section>
      {/each}
    </div>
  {/if}

  <div class="relative">
    <input
      class={`${inputClass} w-full`}
      type="search"
      role="combobox"
      aria-expanded={open}
      aria-controls="grant-scope-listbox"
      placeholder={t("searchScopes")}
      bind:value={query}
      onfocus={() => {
        if (query.trim()) open = true;
      }}
      oninput={() => {
        open = true;
        activeScopeIndex = -1;
      }}
      onkeydown={scopeKeydown}
      {disabled}
    />
    {#if open && !disabled && query.trim()}
      <div
        class="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
        role="listbox"
        id="grant-scope-listbox"
      >
        {#if availableScopes.length === 0}
          <p class="px-3 py-2 text-sm text-neutral-500 dark:text-neutral-400">
            {t("noResults")}
          </p>
        {:else}
          {#each availableScopes.slice(0, 8) as scope (scope.scope)}
            <button
              type="button"
              role="option"
              aria-selected={activeScopeIndex ===
                availableScopes.indexOf(scope)}
              class={`grid w-full rounded-lg px-3 py-2 text-left hover:bg-brand-50 focus-visible:bg-brand-50 dark:hover:bg-neutral-800 ${activeScopeIndex === availableScopes.indexOf(scope) ? "bg-brand-50 dark:bg-neutral-800" : ""}`}
              onclick={() => chooseScope(scope)}
            >
              <span class="text-sm font-medium">{scope.label}</span>
              {#if scope.label !== scope.scope}
                <span
                  class="truncate text-xs text-neutral-500 dark:text-neutral-400"
                >
                  {scope.scope}
                </span>
              {/if}
            </button>
          {/each}
        {/if}
      </div>
    {/if}
  </div>
</div>
