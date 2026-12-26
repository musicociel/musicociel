<script lang="ts">
  import { onMount } from "svelte";
  import { loadApiConfig, type ApiConfig } from "#lib/api";
  import { LIBRARY_ROLES } from "../../../protocol/rights.js";
  import AccessLinks from "./AccessLinks.svelte";
  import Button from "./Button.svelte";
  import RightsPicker from "./RightsPicker.svelte";

  interface GrantRow {
    subject: string;
    roles: string[];
  }

  interface Props {
    scope: string;
    rights?: string[];
    deviceId?: string;
    canManage: boolean;
  }

  let { scope, canManage }: Props = $props();

  let config = $state<ApiConfig | undefined>(undefined);
  let grants = $state<GrantRow[]>([]);
  let isPublic = $state(false);
  let newSubject = $state("");
  let newRoles = $state<string[]>(["viewer"]);
  let error = $state("");

  const libraryName = $derived(scope.slice("library:".length));
  const canTogglePublic = $derived(
    Boolean(config?.isAdmin || (canManage && config?.allowPublicLibraries)),
  );

  async function refresh() {
    error = "";
    try {
      config = await loadApiConfig();
      const res = await fetch(
        `/api/auth/grants?scope=${encodeURIComponent(scope)}`,
        { cache: "no-store" },
      );
      if (res.ok) {
        const data = (await res.json()) as { grants: GrantRow[] };
        grants = data.grants ?? [];
        isPublic = grants.some(
          (g) => g.subject === "anonymous" && g.roles.includes("viewer"),
        );
      }
    } catch {
      error = "Could not load library access.";
    }
  }

  async function setGrant(subject: string, roles: string[]) {
    error = "";
    const res = await fetch("/api/auth/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, scope, roles }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      error = data.error || "Could not update roles.";
      return;
    }
    await refresh();
  }

  async function togglePublic(checked: boolean) {
    const res = await fetch(
      `/api/libraries/${encodeURIComponent(libraryName)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ public: checked }),
      },
    );
    if (!res.ok) {
      error = "Only server admins can make libraries public.";
      return;
    }
    await setGrant("anonymous", checked ? ["viewer"] : []);
  }

  async function addSubject(event: Event) {
    event.preventDefault();
    const subject = newSubject.trim();
    if (!subject) return;
    await setGrant(subject, newRoles);
    newSubject = "";
    newRoles = ["viewer"];
  }

  onMount(() => {
    void refresh();
  });
</script>

<div class="grid gap-4">
  {#if error}
    <p class="text-sm text-red-600" role="alert">{error}</p>
  {/if}

  {#if canTogglePublic}
    <label
      class="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm dark:border-neutral-700"
    >
      <div>
        <div class="font-semibold">Public library</div>
        <div class="text-xs text-neutral-500">
          Allow anonymous visitors to view songs without signing in.
        </div>
      </div>
      <input
        type="checkbox"
        checked={isPublic}
        onchange={(e) => togglePublic(e.currentTarget.checked)}
      />
    </label>
  {/if}

  {#if canManage}
    <section
      class="grid gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700"
    >
      <h3 class="text-sm font-semibold">People, Groups & Tablets</h3>
      <form class="grid gap-2" onsubmit={addSubject}>
        <input
          type="text"
          placeholder="Subject (e.g. user:<id>, group:<id>, client:<id>)"
          bind:value={newSubject}
          class="min-h-9 rounded-lg border border-neutral-200 px-3 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          required
        />
        <RightsPicker
          {scope}
          availableRights={LIBRARY_ROLES}
          bind:selected={newRoles}
        />
        <div>
          <Button type="submit" size="sm" variant="primary">
            Grant access
          </Button>
        </div>
      </form>

      {#if grants.length > 0}
        <ul class="grid gap-2">
          {#each grants as row (row.subject)}
            <li
              class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-700"
            >
              <div>
                <code class="text-xs">{row.subject}</code>
                <span class="ml-2 text-xs text-neutral-500">
                  {row.roles.join(", ")}
                </span>
              </div>
              <Button
                size="sm"
                variant="danger"
                onclick={() => setGrant(row.subject, [])}
              >
                Remove
              </Button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <AccessLinks {scope} active={canManage} />
  {/if}
</div>
