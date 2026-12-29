<script lang="ts">
  import Badge from "@musicociel/ui/Badge.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { authClient } from "./api";
  import type { GroupInfo } from "@musicociel/auth/client";
  import type { AuthUiMessages } from "./messages";

  interface Props {
    selected?: string[];
    disabled?: boolean;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let { selected = $bindable([]), disabled = false, t }: Props = $props();

  let groups = $state<GroupInfo[]>([]);
  let groupNames = $state<Record<string, string>>({});
  let query = $state("");
  let loading = $state(true);
  let loadRequest = 0;

  async function load() {
    const request = ++loadRequest;
    try {
      const result = await authClient.listGroups({ q: query, limit: 100 });
      if (request !== loadRequest) return;
      groups = result.items;
      const names = { ...groupNames };
      for (const group of result.items) names[group.id] = group.name;
      groupNames = names;
    } catch {
      if (request === loadRequest) groups = [];
    } finally {
      if (request === loadRequest) loading = false;
    }
  }

  void load();

  function toggle(id: string) {
    selected = selected.includes(id)
      ? selected.filter((group) => group !== id)
      : [...selected, id];
  }

  function groupName(id: string): string {
    return (
      groupNames[id] ?? groups.find((group) => group.id === id)?.name ?? id
    );
  }
</script>

<div class="grid gap-2">
  {#if selected.length > 0}
    <div class="flex flex-wrap gap-1.5" aria-label={t("selectedGroups")}>
      {#each selected as id (id)}
        <Badge variant="brand">
          <span>{groupName(id)}</span>
          {#if !disabled}
            <button
              type="button"
              class="ml-1 rounded-full px-1"
              aria-label={`${t("remove")} ${groupName(id)}`}
              onclick={() => toggle(id)}
            >
              ×
            </button>
          {/if}
        </Badge>
      {/each}
    </div>
  {/if}
  <input
    class={inputClass}
    type="search"
    placeholder={t("searchGroups")}
    bind:value={query}
    oninput={() => void load()}
    {disabled}
  />
  {#if query.trim()}
    <div
      class="grid max-h-48 gap-1 overflow-auto rounded-xl border border-neutral-200 p-1 dark:border-neutral-800"
    >
      {#if loading}
        <p class="px-2 py-2 text-sm text-neutral-500 dark:text-neutral-400">
          {t("loading")}
        </p>
      {:else if groups.length === 0}
        <p class="px-2 py-2 text-sm text-neutral-500 dark:text-neutral-400">
          {t("noResults")}
        </p>
      {:else}
        {#each groups as group (group.id)}
          <label
            class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-brand-50 dark:hover:bg-neutral-800"
          >
            <input
              type="checkbox"
              checked={selected.includes(group.id)}
              onchange={() => toggle(group.id)}
              {disabled}
            />
            <span class="min-w-0 flex-1 truncate">{group.name}</span>
            <span class="text-xs text-neutral-500 dark:text-neutral-400">
              {group.members.length}
            </span>
          </label>
        {/each}
      {/if}
    </div>
  {/if}
</div>
