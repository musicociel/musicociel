<script lang="ts">
  import { Plus, X } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { rightsForScope } from "../../../protocol/rights.js";
  import { rightsForPreset } from "../access-links.js";
  import type { ScopeOption } from "../access-scopes.js";
  import Button from "./Button.svelte";
  import IconButton from "./IconButton.svelte";
  import RightsPicker from "./RightsPicker.svelte";

  interface Grant {
    scope: string;
    rights: string[];
  }

  interface Props {
    scopeOptions: readonly ScopeOption[];
    grants: readonly Grant[];
    onchange: (grants: Grant[]) => void;
    minGrants: number;
    maxGrants?: number;
    lockedRights?: (scope: string) => readonly string[];
    disabled?: boolean;
    initialPreset?: "first" | "custom";
  }

  let {
    scopeOptions,
    grants,
    onchange,
    minGrants,
    maxGrants = Number.POSITIVE_INFINITY,
    lockedRights,
    disabled = false,
    initialPreset = "custom",
  }: Props = $props();
  let presetByIndex = $state<string[]>([]);
  let previousGrantShape = "";
  let initialized = false;

  const visibleGrantCount = $derived(
    grants.filter((grant) => optionFor(grant.scope)).length,
  );

  function optionFor(scope: string): ScopeOption | undefined {
    return scopeOptions.find((option) => option.scope === scope);
  }

  function lockedRightsFor(scope: string): readonly string[] {
    return lockedRights?.(scope) ?? [];
  }

  function hasLockedRight(grant: Grant): boolean {
    const locked = lockedRightsFor(grant.scope);
    return grant.rights.some((right) => locked.includes(right));
  }

  function presetsFor(scope: string): Array<{ value: string; label: string }> {
    if (scope === "server")
      return [
        { value: "custom", label: m.customPreset() },
        { value: "display", label: m.displayPreset() },
      ];
    if (scope.startsWith("library:"))
      return [
        { value: "read", label: m.readPreset() },
        { value: "edit", label: m.editPreset() },
        { value: "custom", label: m.customPreset() },
      ];
    if (scope.startsWith("display:"))
      return [{ value: "custom", label: m.customPreset() }];
    return [
      { value: "follow", label: m.followPreset() },
      { value: "projector", label: m.projector() },
      { value: "slides", label: m.slidesPreset() },
      { value: "songLeader", label: m.songLeaderPreset() },
      { value: "coLeader", label: m.coLeaderPreset() },
      { value: "custom", label: m.customPreset() },
    ];
  }

  function defaultRights(scope: string): string[] {
    if (scope === "server") return ["edit"];
    if (scope.startsWith("display:")) return ["use"];
    return ["view"];
  }

  function setGrant(index: number, grant: Grant) {
    onchange(grants.map((current, item) => (item === index ? grant : current)));
  }

  function setGrantRights(index: number, rights: string[]) {
    const grant = grants[index];
    if (!grant) return;
    if (
      !rights.length &&
      minGrants === 0 &&
      visibleGrantCount > minGrants &&
      !hasLockedRight(grant)
    ) {
      onchange(grants.filter((_, item) => item !== index));
      return;
    }
    setGrant(index, { ...grant, rights });
  }

  function choosePreset(index: number, preset: string) {
    const grant = grants[index];
    if (!grant) return;
    presetByIndex = presetByIndex.map((current, item) =>
      item === index ? preset : current,
    );
    if (preset === "custom") return;
    const allowed = new Set(optionFor(grant.scope)?.rights ?? []);
    const locked = grant.rights.filter((right) =>
      lockedRightsFor(grant.scope).includes(right),
    );
    setGrant(index, {
      ...grant,
      rights: [
        ...new Set([
          ...rightsForPreset(grant.scope, preset).filter((right) =>
            allowed.has(right),
          ),
          ...locked,
        ]),
      ],
    });
  }

  function addGrant() {
    const scope = scopeOptions.find(
      (option) => !grants.some((grant) => grant.scope === option.scope),
    )?.scope;
    if (!scope || grants.length >= maxGrants) return;
    onchange([...grants, { scope, rights: defaultRights(scope) }]);
  }

  function changeGrantScope(index: number, scope: string) {
    if (!optionFor(scope)) return;
    setGrant(index, { scope, rights: defaultRights(scope) });
  }

  function removeGrant(index: number) {
    const grant = grants[index];
    if (!grant || visibleGrantCount <= minGrants || hasLockedRight(grant))
      return;
    onchange(grants.filter((_, item) => item !== index));
  }

  function disabledRightsFor(scope: string): string[] {
    const optionRights = new Set(optionFor(scope)?.rights ?? []);
    const locked = new Set(lockedRightsFor(scope));
    return rightsForScope(scope).filter(
      (right) => !optionRights.has(right) || locked.has(right),
    );
  }

  $effect(() => {
    const shape = JSON.stringify(grants.map((grant) => grant.scope));
    if (!initialized) {
      initialized = true;
      previousGrantShape = shape;
      const first = grants[0];
      const initial = first
        ? initialPreset === "first"
          ? (presetsFor(first.scope)[0]?.value ?? "custom")
          : "custom"
        : "custom";
      presetByIndex = grants.map((_, index) =>
        index === 0 ? initial : "custom",
      );
      if (
        initialPreset === "first" &&
        first &&
        !first.rights.length &&
        optionFor(first.scope)
      ) {
        const preset = presetsFor(first.scope)[0]?.value ?? "custom";
        const rights =
          preset === "custom"
            ? defaultRights(first.scope)
            : rightsForPreset(first.scope, preset).filter((right) =>
                optionFor(first.scope)?.rights.includes(right),
              );
        setGrant(0, { ...first, rights });
      }
      return;
    }
    if (shape !== previousGrantShape) {
      previousGrantShape = shape;
      presetByIndex = grants.map(() => "custom");
    }
  });
</script>

<fieldset class="grid gap-3" {disabled}>
  <legend
    class="text-xs font-semibold uppercase tracking-wide text-neutral-500"
  >
    {m.grantScopes()}
  </legend>
  {#each grants as grant, index (index)}
    {#if optionFor(grant.scope)}
      <section
        class="grid min-w-0 gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
      >
        <div class="flex items-end gap-2">
          <label class="grid min-w-0 flex-1 gap-1 text-sm">
            <span
              class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              {m.scope()}
            </span>
            <select
              aria-label={m.scope()}
              value={grant.scope}
              disabled={disabled || hasLockedRight(grant)}
              onchange={(event) =>
                changeGrantScope(index, event.currentTarget.value)}
              class="min-h-10 min-w-0 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
            >
              {#each scopeOptions as option (option.scope)}
                <option
                  value={option.scope}
                  disabled={grants.some(
                    (item, itemIndex) =>
                      itemIndex !== index && item.scope === option.scope,
                  )}
                >
                  {option.label}
                </option>
              {/each}
            </select>
          </label>
          {#if visibleGrantCount > minGrants && !hasLockedRight(grant)}
            <IconButton
              icon={X}
              label={m.removeScopeGrant()}
              {disabled}
              onclick={() => removeGrant(index)}
            />
          {/if}
        </div>
        {#if presetsFor(grant.scope).length > 1}
          <label class="grid gap-1 text-sm">
            <span
              class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              {m.linkPreset()}
            </span>
            <select
              aria-label={m.linkPreset()}
              value={presetByIndex[index] ?? "custom"}
              disabled={disabled || hasLockedRight(grant)}
              onchange={(event) =>
                choosePreset(index, event.currentTarget.value)}
              class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
            >
              {#each presetsFor(grant.scope) as preset (preset.value)}
                <option value={preset.value}>{preset.label}</option>
              {/each}
            </select>
          </label>
        {/if}
        <div class="grid gap-1">
          <p class="text-xs font-medium text-neutral-600 dark:text-neutral-300">
            {m.rights()}
          </p>
          <RightsPicker
            scope={grant.scope}
            available={optionFor(grant.scope)?.rights ?? []}
            value={grant.rights}
            {disabled}
            disabledRights={disabledRightsFor(grant.scope)}
            onchange={(next) => setGrantRights(index, next)}
          />
        </div>
      </section>
    {/if}
  {/each}
  {#if visibleGrantCount < maxGrants && scopeOptions.some((option) => !grants.some((grant) => grant.scope === option.scope))}
    <Button
      variant="secondary"
      icon={Plus}
      size="sm"
      {disabled}
      onclick={addGrant}
    >
      {m.addScopeGrant()}
    </Button>
  {/if}
</fieldset>
