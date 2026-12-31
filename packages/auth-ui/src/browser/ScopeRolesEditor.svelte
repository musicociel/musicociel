<script lang="ts">
  import { Check, Link2 } from "@lucide/svelte";
  import { SvelteSet } from "svelte/reactivity";
  import type { UiScope } from "./api";
  import type { AuthUiMessages } from "./messages";

  type RoleState = "unselected" | "explicit" | "implied";

  interface Props {
    scope: UiScope;
    roles?: string[];
    mode?: "user" | "device" | "pass" | "invite" | "pat";
    disabled?: boolean;
    idPrefix?: string;
    onRolesChange?: (roles: string[]) => void;
    lockedRoles?: string[];
    partiallyLockedRoles?: string[];
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let {
    scope,
    roles = $bindable([]),
    mode = "user",
    disabled = false,
    idPrefix = `scope-${scope.scope}`,
    onRolesChange,
    lockedRoles = [],
    partiallyLockedRoles = [],
    t,
  }: Props = $props();

  function descriptor(role: string) {
    return scope.roles.find((candidate) => candidate.role === role);
  }

  function roleAllowed(role: string): boolean {
    const item = descriptor(role);
    if (!item) return false;
    if (mode === "pass") return item.passAllowed;
    if (mode === "device") return item.deviceAllowed;
    if (mode === "pat") return item.patAllowed;
    return true;
  }

  const ordered = $derived(scope.orderedRoles.filter(roleAllowed));
  const flat = $derived(scope.flatRoles.filter(roleAllowed));

  function roleLabel(role: string): string {
    return descriptor(role)?.label ?? role;
  }

  function explicitRoles(): string[] {
    return [...new Set(roles)];
  }

  function impliedRoles(explicit: readonly string[]): Set<string> {
    const implied = new SvelteSet<string>();
    for (const role of explicit) {
      for (const candidate of descriptor(role)?.implies ?? []) {
        if (!explicit.includes(candidate)) implied.add(candidate);
      }
    }
    return implied;
  }

  function impliedBy(role: string, explicit: readonly string[]): string {
    const source = explicit.find((candidate) =>
      descriptor(candidate)?.implies?.includes(role),
    );
    return source ? roleLabel(source) : "";
  }

  function flatState(role: string): RoleState {
    const explicit = explicitRoles();
    if (explicit.includes(role)) return "explicit";
    return impliedRoles(explicit).has(role) ? "implied" : "unselected";
  }

  function roleTitle(role: string, state: RoleState): string {
    const explicit = explicitRoles();
    const source = impliedBy(role, explicit);
    const parts: string[] = [];
    const implied = descriptor(role)?.implies ?? [];
    if (implied.length > 0) {
      parts.push(
        t("includesRoles", {
          roles: implied.map((candidate) => roleLabel(candidate)).join(", "),
        }),
      );
    }
    if (state === "implied" && source) {
      parts.push(t("includedByRole", { role: source }));
    }
    return parts.join(" — ");
  }

  function lockClass(role: string): string {
    if (lockedRoles.includes(role)) return "opacity-55 line-through";
    if (partiallyLockedRoles.includes(role)) return "opacity-75";
    return "";
  }

  function pillClass(state: RoleState): string {
    if (state === "explicit") {
      return "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-100";
    }
    if (state === "implied") {
      return "border-dashed border-brand-400 bg-brand-50/60 text-brand-700 dark:border-brand-700 dark:bg-brand-950/60 dark:text-brand-200";
    }
    return "border-neutral-200 text-neutral-700 hover:border-brand-300 dark:border-neutral-700 dark:text-neutral-200";
  }

  function selectedOrdered(): string {
    return (
      [...scope.orderedRoles].reverse().find((role) => roles.includes(role)) ??
      ""
    );
  }

  function update(next: string[]) {
    roles = [...new Set(next)].filter(Boolean);
    onRolesChange?.(roles);
  }

  function chooseOrdered(tier: string) {
    const selectedFlat = roles.filter((role) => scope.flatRoles.includes(role));
    update([tier, ...selectedFlat]);
  }

  function toggleFlat(role: string) {
    if (flatState(role) === "implied") return;
    const selectedOrderedRoles = roles.filter((candidate) =>
      scope.orderedRoles.includes(candidate),
    );
    const selectedFlat = roles.filter((candidate) =>
      scope.flatRoles.includes(candidate),
    );
    const impliedByRole = descriptor(role)?.implies ?? [];
    const nextFlat = selectedFlat.includes(role)
      ? selectedFlat.filter((candidate) => candidate !== role)
      : [
          ...selectedFlat.filter(
            (candidate) => !impliedByRole.includes(candidate),
          ),
          role,
        ];
    update([...selectedOrderedRoles, ...nextFlat]);
  }
</script>

<div class="grid gap-3">
  {#if ordered.length > 0}
    <div class="grid gap-1.5">
      <span class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
        {t("accessLevel")}
      </span>
      <div class="flex flex-wrap gap-1.5" role="radiogroup">
        {#each ordered as role (role)}
          {const checked = $derived(selectedOrdered() === role)}
          <label
            class={`relative inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium focus-within:ring-2 focus-within:ring-inset focus-within:ring-brand-500 ${pillClass(checked ? "explicit" : "unselected")} ${lockClass(role)} ${disabled ? "opacity-60" : ""}`}
            title={roleTitle(role, checked ? "explicit" : "unselected")}
          >
            <input
              class="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
              type="radio"
              name={`${idPrefix}-ordered`}
              {checked}
              {disabled}
              onchange={() => chooseOrdered(role)}
            />
            {#if checked}<Check size={13} aria-hidden="true" />{/if}
            {roleLabel(role)}
          </label>
        {/each}
      </div>
    </div>
  {/if}
  {#if flat.length > 0}
    <div class="flex flex-wrap gap-1.5">
      {#each flat as role (role)}
        {const state = $derived(flatState(role))}
        <label
          class={`relative inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium focus-within:ring-2 focus-within:ring-inset focus-within:ring-brand-500 ${pillClass(state)} ${lockClass(role)} ${disabled || state === "implied" ? "cursor-not-allowed opacity-75" : "cursor-pointer"}`}
          title={roleTitle(role, state)}
        >
          <input
            class="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
            type="checkbox"
            checked={state !== "unselected"}
            disabled={disabled || state === "implied"}
            onchange={() => toggleFlat(role)}
          />
          {#if state === "explicit"}
            <Check size={13} aria-hidden="true" />
          {:else if state === "implied"}
            <Link2 size={13} aria-hidden="true" />
          {/if}
          {roleLabel(role)}
        </label>
      {/each}
    </div>
  {/if}
</div>
