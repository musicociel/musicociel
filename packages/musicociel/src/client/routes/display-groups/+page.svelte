<script lang="ts">
  import { onMount } from "svelte";
  import Badge from "@musicociel/ui/Badge.svelte";
  import Button from "@musicociel/ui/Button.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import { elevatedFetch } from "#lib/elevation";
  import * as m from "#lib/paraglide/messages.js";
  import { loadApiConfig, type ApiConfig } from "#lib/api";
  import { confirmAction } from "#lib/confirm.svelte";
  import { formatDateTime } from "#lib/format-date";

  interface DisplayDevice {
    id: string;
    code: string;
    label: string;
    mode?: string;
  }

  interface DisplayGroupRow {
    id: string;
    name: string;
    displayClientIds: string[];
    displays: DisplayDevice[];
    room?: string;
    sessionTitle?: string;
    sessionCreated?: string;
  }

  interface DeviceRow {
    device: {
      id: string;
      code: string;
      label: string;
    };
  }

  let apiConfig = $state<ApiConfig | undefined>();
  let displayGroups = $state<DisplayGroupRow[]>([]);
  let devices = $state<DeviceRow[]>([]);
  let createName = $state("");
  let displayChoice = $state<Record<string, string>>({});
  let loading = $state(true);
  let error = $state("");

  const isAdmin = $derived(Boolean(apiConfig?.superuser));

  function errorText(code: string): string {
    if (code === "group_create_failed") return m.displayGroupCreateFailed();
    if (code === "group_delete_failed") return m.displayGroupDeleteFailed();
    if (code === "group_update_failed") return m.displayGroupUpdateFailed();
    return m.displayGroupsLoadFailed();
  }

  async function refreshDisplayGroups() {
    const response = await fetch("/api/display-groups", { cache: "no-store" });
    if (!response.ok) throw new Error("load_failed");
    displayGroups = (await response.json()) as DisplayGroupRow[];
  }

  async function refreshDevices() {
    const response = await fetch("/api/auth/devices?offset=0&limit=200", {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("load_failed");
    const page = (await response.json()) as {
      items: DeviceRow[];
      total: number;
    };
    devices = page.items;
  }

  async function refresh() {
    loading = true;
    error = "";
    try {
      await Promise.all([refreshDisplayGroups(), refreshDevices()]);
    } catch {
      error = "load_failed";
    } finally {
      loading = false;
    }
  }

  async function createDisplayGroup(event: Event) {
    event.preventDefault();
    error = "";
    const response = await elevatedFetch("/api/display-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: createName.trim() }),
    });
    if (!response.ok) {
      error = "group_create_failed";
      return;
    }
    createName = "";
    await refreshDisplayGroups();
  }

  async function setDisplays(group: DisplayGroupRow, ids: string[]) {
    error = "";
    const response = await elevatedFetch(
      `/api/display-groups/${encodeURIComponent(group.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayClientIds: ids }),
      },
    );
    if (!response.ok) {
      error = "group_update_failed";
      return;
    }
    await refreshDisplayGroups();
  }

  async function deleteDisplayGroup(group: DisplayGroupRow) {
    const confirmed = await confirmAction({
      title: group.name,
      message: m.confirmDeleteGroup({ name: group.name }),
      confirmLabel: m.delete(),
    });
    if (!confirmed) return;
    error = "";
    const response = await elevatedFetch(
      `/api/display-groups/${encodeURIComponent(group.id)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      error = "group_delete_failed";
      return;
    }
    await refreshDisplayGroups();
  }

  function availableDevicesFor(group: DisplayGroupRow) {
    return devices
      .map((row) => row.device)
      .filter((device) => !group.displayClientIds.includes(device.id));
  }

  onMount(() => {
    void (async () => {
      try {
        apiConfig = await loadApiConfig();
      } catch {
        apiConfig = undefined;
      }
      if (apiConfig?.superuser) await refresh();
      else loading = false;
    })();
  });
</script>

<svelte:head>
  <title>{m.displayGroupsTitle()} · {m.appName()}</title>
</svelte:head>

<!-- Canonical /auth pages are server routes outside the SvelteKit router. -->
<!-- eslint-disable svelte/no-navigation-without-resolve -->

<main class="mx-auto grid w-full max-w-5xl gap-4 px-4 py-5">
  <div class="grid gap-1">
    <h1 class="text-xl font-semibold">{m.displayGroupsTitle()}</h1>
  </div>

  {#if error}
    <p
      role="alert"
      class="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200"
    >
      {errorText(error)}
    </p>
  {/if}

  {#if !isAdmin && !loading}
    <p class="text-sm text-neutral-600 dark:text-neutral-300">
      {m.forbidden()}
    </p>
  {:else if loading}
    <p class="text-sm text-neutral-500">{m.loading()}</p>
  {:else}
    <section
      class="grid gap-4 rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-900"
    >
      <form
        class="flex min-w-0 flex-wrap items-end gap-2"
        onsubmit={createDisplayGroup}
      >
        <label class="grid min-w-52 flex-1 gap-1 text-sm">
          <span
            class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
          >
            {m.displayGroupName()}
          </span>
          <input required class={inputClass} bind:value={createName} />
        </label>
        <Button type="submit" variant="primary">
          {m.createDisplayGroup()}
        </Button>
      </form>

      {#if displayGroups.length === 0}
        <p class="text-sm text-neutral-500">{m.noDisplayGroups()}</p>
      {:else}
        <ul class="grid gap-3">
          {#each displayGroups as group (group.id)}
            <li
              class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="min-w-0">
                  <h2 class="truncate font-medium">{group.name}</h2>
                  {#if group.room}
                    <p class="text-xs text-neutral-500">
                      {m.currentCastSession({
                        name:
                          group.sessionTitle ||
                          (group.sessionCreated
                            ? m.sessionAt({
                                date: formatDateTime(group.sessionCreated),
                              })
                            : group.room),
                      })}
                    </p>
                  {/if}
                </div>
                <div class="flex flex-wrap gap-2">
                  <a
                    class="inline-flex min-h-9 items-center rounded-lg border border-neutral-200 px-3 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
                    href={`/auth/access/${encodeURIComponent(`displayGroup:${group.id}`)}`}
                  >
                    {m.whoCanCast()}
                  </a>
                  <Button
                    size="sm"
                    variant="danger"
                    onclick={() => void deleteDisplayGroup(group)}
                  >
                    {m.delete()}
                  </Button>
                </div>
              </div>

              {#if group.displays.length === 0}
                <p class="text-sm text-neutral-500">{m.noDisplaysInGroup()}</p>
              {:else}
                <div class="flex flex-wrap gap-2">
                  {#each group.displays as display (display.id)}
                    <Badge>
                      <span>{display.label}</span>
                      <span class="text-xs opacity-75">
                        {m.displayModeCode({
                          mode:
                            display.mode === "obs" ? m.obs() : m.projector(),
                          code: display.code,
                        })}
                      </span>
                      <button
                        type="button"
                        class="ml-1 rounded-full px-1 font-bold"
                        aria-label={m.remove()}
                        onclick={() =>
                          void setDisplays(
                            group,
                            group.displayClientIds.filter(
                              (id) => id !== display.id,
                            ),
                          )}
                      >
                        ×
                      </button>
                    </Badge>
                  {/each}
                </div>
              {/if}

              {#if availableDevicesFor(group).length > 0}
                <div class="flex min-w-0 flex-wrap gap-2">
                  <label class="sr-only" for={`display-choice-${group.id}`}>
                    {m.addDisplay()}
                  </label>
                  <select
                    id={`display-choice-${group.id}`}
                    value={displayChoice[group.id] ?? ""}
                    onchange={(event) =>
                      (displayChoice = {
                        ...displayChoice,
                        [group.id]: event.currentTarget.value,
                      })}
                    class="min-h-10 min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white px-3 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  >
                    <option value="">{m.addDisplay()}</option>
                    {#each availableDevicesFor(group) as device (device.id)}
                      <option value={device.id}>
                        {device.label} · {device.code}
                      </option>
                    {/each}
                  </select>
                  <Button
                    variant="secondary"
                    disabled={!displayChoice[group.id]}
                    onclick={() => {
                      const id = displayChoice[group.id];
                      if (!id) return;
                      void setDisplays(group, [...group.displayClientIds, id]);
                      displayChoice = { ...displayChoice, [group.id]: "" };
                    }}
                  >
                    {m.addDisplay()}
                  </Button>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</main>
