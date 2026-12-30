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

  function roleLabels(entry: PatScope): string {
    const configured = config.patScopes.find(
      (candidate) => candidate.scope === entry.scope,
    );
    return entry.rights
      .map(
        (right) =>
          configured?.roles.find((candidate) => candidate.role === right)
            ?.label ?? right,
      )
      .join(", ");
  }
</script>

{#if !scopes || scopes.length === 0}
  <Badge class="w-fit">{t("allPatEligibleRights")}</Badge>
{:else}
  <ul class="grid gap-1">
    {#each scopes as entry (`${entry.scope}\0${entry.rights.join("\0")}`)}
      <li class="text-xs">
        <span class="font-medium">{scopeLabel(entry.scope)}</span>
        <span class="text-neutral-500 dark:text-neutral-400">
          · {roleLabels(entry)}
        </span>
      </li>
    {/each}
  </ul>
{/if}
