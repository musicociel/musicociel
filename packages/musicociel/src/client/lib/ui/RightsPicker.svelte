<script lang="ts">
  import { impliedRights, rightsForScope } from "../../../protocol/rights.js";
  import { toggleDirectRight } from "../access-links.js";
  import { includedIn, rightLabel } from "../rights-labels.js";

  interface Props {
    scope: string;
    available: readonly string[];
    value: readonly string[];
    onchange: (rights: string[]) => void;
    disabledRights?: readonly string[];
    disabled?: boolean;
  }

  let {
    scope,
    available,
    value,
    onchange,
    disabledRights = [],
    disabled = false,
  }: Props = $props();

  function impliedBy(right: string): string | undefined {
    return value.find((selected) =>
      impliedRights(scope, selected).includes(right),
    );
  }

  function toggle(right: string, checked: boolean) {
    onchange(toggleDirectRight(scope, value, right, checked));
  }
</script>

<fieldset class="grid grid-cols-2 gap-x-3 gap-y-1">
  {#each rightsForScope(scope) as right (right)}
    <label
      class="flex min-h-8 items-center gap-2 text-xs"
      title={impliedBy(right)
        ? includedIn(impliedBy(right)!, scope)
        : undefined}
    >
      <input
        type="checkbox"
        checked={value.includes(right) || Boolean(impliedBy(right))}
        disabled={disabled ||
          Boolean(impliedBy(right)) ||
          !available.includes(right) ||
          disabledRights.includes(right)}
        onchange={(event) => toggle(right, event.currentTarget.checked)}
        class="h-4 w-4 accent-brand-700"
      />
      <span>{rightLabel(right, scope)}</span>
    </label>
  {/each}
</fieldset>
