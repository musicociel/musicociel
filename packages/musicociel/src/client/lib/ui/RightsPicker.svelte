<script lang="ts">
  import { rolesForScope } from "../../../protocol/rights.js";
  import { impliedRoles, toggleDirectRight } from "../access-links.js";
  import { includedIn, rightLabel } from "../rights-labels.js";

  interface Props {
    scope: string;
    selected: string[];
    availableRights?: readonly string[];
    disabledRights?: readonly string[];
    disabled?: boolean;
    onchange?: (rights: string[]) => void;
  }

  let {
    scope,
    selected = $bindable<string[]>([]),
    availableRights,
    disabledRights = [],
    disabled = false,
    onchange,
  }: Props = $props();

  const allRights = $derived(availableRights ?? rolesForScope(scope));
  const disabledSet = $derived(new Set(disabledRights));

  function impliedBy(right: string): string | undefined {
    return selected.find(
      (higher) =>
        higher !== right && impliedRoles(scope, higher).includes(right),
    );
  }

  function toggle(right: string, checked: boolean) {
    selected = toggleDirectRight(scope, selected, right, checked);
    onchange?.(selected);
  }
</script>

<div class="flex flex-wrap gap-2">
  {#each allRights as right (right)}
    <label
      class={[
        "inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900",
        (disabled || Boolean(impliedBy(right)) || disabledSet.has(right)) &&
          "opacity-60",
      ]}
    >
      <input
        type="checkbox"
        checked={selected.includes(right) || Boolean(impliedBy(right))}
        disabled={disabled ||
          Boolean(impliedBy(right)) ||
          disabledSet.has(right)}
        onchange={(e) => toggle(right, e.currentTarget.checked)}
      />
      <span>{rightLabel(right, scope)}</span>
      {#if impliedBy(right)}
        <span class="text-xs text-neutral-500">
          ({includedIn(impliedBy(right)!, scope)})
        </span>
      {/if}
    </label>
  {/each}
</div>
