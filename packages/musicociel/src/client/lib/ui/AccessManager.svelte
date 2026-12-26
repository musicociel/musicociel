<script lang="ts">
  import { resolve } from "$app/paths";
  import { onMount } from "svelte";
  import * as m from "../paraglide/messages.js";
  import { loadApiConfig, type ApiConfig } from "../api.js";
  import SegmentedControl from "./SegmentedControl.svelte";
  import UsersTab from "./access/UsersTab.svelte";
  import GroupsTab from "./access/GroupsTab.svelte";
  import InvitesTab from "./access/InvitesTab.svelte";
  import DevicesTab from "./access/DevicesTab.svelte";

  let config = $state<ApiConfig | undefined>(undefined);
  let loading = $state(true);
  let error = $state(false);
  let section = $state<"users" | "groups" | "invites" | "devices">("users");

  onMount(() => {
    void loadApiConfig()
      .then((value) => (config = value))
      .catch(() => (error = true))
      .finally(() => (loading = false));
  });
</script>

<div class="mx-auto grid max-w-4xl gap-5 p-4 pb-16">
  {#if loading}
    <p class="text-sm text-neutral-500">{m.loading()}</p>
  {:else if error}
    <p class="text-sm text-red-700 dark:text-red-300" role="alert">
      {m.listLoadFailed()}
    </p>
  {:else if !config?.isAdmin}
    <section
      class="rounded-xl border border-neutral-200 p-6 text-sm dark:border-neutral-700"
    >
      <p>{m.accessAdminRequired()}</p>
      <a class="mt-2 inline-block underline" href={resolve("/login")}>
        {m.signIn()}
      </a>
    </section>
  {:else}
    <SegmentedControl
      ariaLabel={m.accessSections()}
      options={[
        { value: "users", label: m.accessUsers() },
        { value: "groups", label: m.accessGroups() },
        { value: "invites", label: m.accessInvites() },
        { value: "devices", label: m.accessDevices() },
      ]}
      value={section}
      onChange={(next) =>
        (section = next as "users" | "groups" | "invites" | "devices")}
    />
    {#if section === "users"}
      <UsersTab />
    {:else if section === "groups"}
      <GroupsTab />
    {:else if section === "invites"}
      <InvitesTab />
    {:else}
      <DevicesTab />
    {/if}
  {/if}
</div>
