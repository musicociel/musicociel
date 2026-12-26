<script lang="ts">
  import type { ScopeOption } from "../access-scopes.js";
  import Button from "./Button.svelte";
  import RightsPicker from "./RightsPicker.svelte";

  interface Props {
    subject: string;
    scopeOptions: ScopeOption[];
    grantsByScope: Record<string, string[]>;
    disabledRolesByScope?: Record<string, string[]>;
    onSave: (scope: string, roles: string[]) => Promise<void>;
  }

  let {
    subject,
    scopeOptions,
    grantsByScope,
    disabledRolesByScope = {},
    onSave,
  }: Props = $props();

  let selectedScope = $state("");
  let draftRoles = $state<string[]>([]);
  let saving = $state(false);

  const currentOption = $derived(
    scopeOptions.find((o) => o.scope === selectedScope) ?? scopeOptions[0],
  );

  $effect(() => {
    if (!selectedScope && scopeOptions[0]) {
      selectedScope = scopeOptions[0].scope;
    }
  });

  $effect(() => {
    const scope = currentOption?.scope;
    if (scope) {
      draftRoles = [...(grantsByScope[scope] ?? [])];
    }
  });

  async function save() {
    if (!currentOption) return;
    saving = true;
    try {
      await onSave(currentOption.scope, draftRoles);
    } finally {
      saving = false;
    }
  }
</script>

<div class="grid gap-3 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/60">
  <div class="flex flex-wrap items-center gap-2">
    <span class="text-xs font-medium text-neutral-500">
      Scope for {subject}:
    </span>
    <select
      bind:value={selectedScope}
      class="min-h-8 rounded border border-neutral-200 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
    >
      {#each scopeOptions as opt (opt.scope)}
        <option value={opt.scope}>{opt.label}</option>
      {/each}
    </select>
  </div>

  {#if currentOption}
    <RightsPicker
      scope={currentOption.scope}
      availableRights={currentOption.roles}
      disabledRights={disabledRolesByScope[currentOption.scope] ?? []}
      bind:selected={draftRoles}
    />
    <div>
      <Button size="sm" variant="primary" disabled={saving} onclick={save}>
        {saving ? "Saving…" : "Save roles"}
      </Button>
    </div>
  {/if}
</div>
