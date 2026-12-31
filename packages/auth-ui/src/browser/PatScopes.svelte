<script lang="ts">
  import Badge from "@musicociel/ui/Badge.svelte";
  import type { PatScope } from "@musicociel/auth/client";
  import type { UiConfig } from "./api";
  import type { Translate } from "./page-utils";

  interface Props {
    scopes?: PatScope[];
    config: UiConfig;
    t: Translate;
  }

  let { scopes, config, t }: Props = $props();

  function scopeLabel(scope: string): string {
    return (
      config.patScopes.find((candidate) => candidate.scope === scope)?.label ??
      scope
    );
  }

  function roleLabel(entry: PatScope, right: string): string {
    const configured = config.patScopes.find(
      (candidate) => candidate.scope === entry.scope,
    );
    return (
      configured?.roles.find((candidate) => candidate.role === right)?.label ??
      right
    );
  }
</script>

{#if !scopes || scopes.length === 0}
  <Badge class="w-fit">{t("allPatEligibleRights")}</Badge>
{:else}
  <ul class="grid gap-1.5">
    {#each scopes as entry (`${entry.scope}\0${entry.rights.join("\0")}`)}
      <li class="flex flex-wrap items-center gap-1.5 text-xs">
        <span class="font-medium">{scopeLabel(entry.scope)}</span>
        {#each entry.rights as right (right)}
          <span
            class="rounded-full border border-brand-200 bg-brand-50 px-2 py-0.5 text-brand-800 dark:border-brand-800 dark:bg-brand-950 dark:text-brand-100"
          >
            {roleLabel(entry, right)}
          </span>
        {/each}
      </li>
    {/each}
  </ul>
{/if}
