<script lang="ts">
  import { onMount } from "svelte";
  import { loadApiConfig, type ApiConfig } from "#lib/api";
  import * as m from "../paraglide/messages.js";
  import {
    LIBRARY_ORDERED_ROLES,
    LIBRARY_ROLES,
  } from "../../../protocol/rights.js";
  import AccessLinks from "./AccessLinks.svelte";
  import ScopeAccessList from "./ScopeAccessList.svelte";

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
  let isPublic = $state(false);
  let refreshVersion = $state(0);
  let error = $state("");

  const libraryName = $derived(scope.slice("library:".length));
  const canTogglePublic = $derived(
    Boolean(config?.isAdmin || (canManage && config?.allowPublicLibraries)),
  );
  const assignableRoles = $derived(
    config?.isAdmin || config?.allowGitAccess
      ? LIBRARY_ROLES
      : LIBRARY_ORDERED_ROLES,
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
        isPublic = data.grants.some(
          (g) => g.subject === "anonymous" && g.roles.includes("viewer"),
        );
      }
    } catch {
      error = "load_failed";
    }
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
      error = "public_update_failed";
      return;
    }
    const grantRes = await fetch("/api/auth/grants", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject: "anonymous",
        scope,
        roles: checked ? ["viewer"] : [],
      }),
    });
    if (!grantRes.ok) {
      error = "public_update_failed";
      return;
    }
    refreshVersion += 1;
    await refresh();
  }

  onMount(() => {
    void refresh();
  });
</script>

<div class="grid gap-4">
  {#if error}
    <p class="text-sm text-red-600" role="alert">
      {error === "public_update_failed"
        ? m.publicLibraryUpdateFailed()
        : m.libraryAccessLoadFailed()}
    </p>
  {/if}

  {#if canTogglePublic}
    <label
      class="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 p-3 text-sm dark:border-neutral-700"
    >
      <div>
        <div class="font-semibold">{m.publicLibraryLabel()}</div>
        <div class="text-xs text-neutral-500">
          {m.publicLibraryDescription()}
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
      <h3 class="text-sm font-semibold">{m.peopleGroupsDevices()}</h3>
      <ScopeAccessList
        {scope}
        roles={assignableRoles}
        kinds={["user", "group", "client"]}
        defaultRoles={["viewer"]}
        {refreshVersion}
      />
    </section>

    <AccessLinks {scope} active={canManage} />
  {/if}
</div>
