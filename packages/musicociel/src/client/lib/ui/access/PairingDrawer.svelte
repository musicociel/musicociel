<script lang="ts">
  import QRCode from "qrcode";
  import { onDestroy, onMount } from "svelte";
  import { SvelteURL } from "svelte/reactivity";
  import type { ListedClient } from "@musicociel/auth/server";
  import * as m from "../../paraglide/messages.js";
  import { apiErrorMessage } from "../../api-errors.js";
  import {
    blockedClientRoles,
    groupMembershipRestriction,
    loadGroupAccessInfo,
  } from "../../group-client-access.js";
  import {
    clientAllowed,
    displayGroupScope,
  } from "../../../../protocol/rights.js";
  import type { LibraryHead } from "../../api.js";
  import type { DirectoryEntry } from "@musicociel/auth";
  import { resolveSubjects } from "../../subjects.svelte.js";
  import Button from "../Button.svelte";
  import Drawer from "../Drawer.svelte";
  import SubjectChip from "../SubjectChip.svelte";
  import SubjectPicker from "../SubjectPicker.svelte";

  interface DisplayGroupRow {
    id: string;
    name: string;
    displayClientIds: string[];
  }

  interface Props {
    displayGroups: DisplayGroupRow[];
    reconnectClientId?: string;
    onClose: () => void;
    onComplete: () => void;
  }

  let { displayGroups, reconnectClientId, onClose, onComplete }: Props =
    $props();
  let step = $state(1);
  let label = $state("");
  let selectedDisplayGroup = $state("");
  let libraries = $state<LibraryHead[]>([]);
  let libraryAccess = $state<Record<string, "none" | "viewer" | "editor">>({});
  let canStartSessions = $state(false);
  let castGroups = $state<string[]>([]);
  let memberGroups = $state<DirectoryEntry[]>([]);
  let memberGroupNames = $state<Map<string, DirectoryEntry>>(new Map());
  let pairingId = $state("");
  let pairingExpires = $state("");
  let pairingUrl = $state("");
  let pairingQr = $state("");
  let pairingStatus = $state<"pending" | "redeemed" | "expired">("pending");
  let pairedClient = $state<ListedClient["client"] | undefined>(undefined);
  let error = $state("");
  let pairingCreateError = $state("");
  let memberGroupRestrictions = $state(new Map<string, string>());
  let polling: ReturnType<typeof setInterval> | undefined;

  $effect(() => {
    const subjects = memberGroups.map((entry) => entry.subject);
    void resolveSubjects(subjects).then(
      (entries) => (memberGroupNames = entries),
    );
  });

  async function loadLibraries() {
    const response = await fetch("/api/libraries", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as
      LibraryHead[] | { libraries?: LibraryHead[] };
    libraries = Array.isArray(data) ? data : (data.libraries ?? []);
  }

  async function loadGroupRestrictions() {
    try {
      const groups = await loadGroupAccessInfo();
      memberGroupRestrictions = new Map(
        groups.flatMap((group) => {
          const blockedRoles = blockedClientRoles(group.grants);
          return blockedRoles.length
            ? [
                [
                  `group:${group.id}`,
                  groupMembershipRestriction(blockedRoles, true),
                ],
              ]
            : [];
        }),
      );
    } catch {
      memberGroupRestrictions = new Map();
    }
  }

  function selectedGrants(): Array<{ scope: string; roles: string[] }> {
    const grants: Array<{ scope: string; roles: string[] }> = [];
    for (const library of libraries) {
      const role = libraryAccess[library.name] ?? "none";
      if (role !== "none") {
        grants.push({ scope: `library:${library.name}`, roles: [role] });
      }
    }
    if (canStartSessions && clientAllowed("server", "createSessions")) {
      grants.push({ scope: "server", roles: ["createSessions"] });
    }
    for (const groupId of castGroups) {
      const scope = displayGroupScope(groupId);
      if (clientAllowed(scope, "cast")) {
        grants.push({ scope, roles: ["cast"] });
      }
    }
    return grants;
  }

  async function beginPairing() {
    error = "";
    pairingCreateError = "";
    const body = reconnectClientId
      ? { reconnectClientId }
      : {
          label: label.trim() || m.defaultDeviceName(),
          grants: selectedGrants(),
          groups: memberGroups.map((entry) =>
            entry.subject.slice("group:".length),
          ),
        };
    const response = await fetch("/api/auth/clients/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      error = "pairing_create_failed";
      const data = (await response.json().catch(() => ({}))) as {
        error?: unknown;
        blockedRoles?: unknown;
        devices?: unknown;
      };
      pairingCreateError = apiErrorMessage(
        data.error,
        () => m.pairingCreateFailed(),
        data,
      );
      return;
    }
    const data = (await response.json()) as {
      pairing: { id: string; secret: string; expires: string };
    };
    pairingId = data.pairing.id;
    pairingExpires = data.pairing.expires;
    const url = new SvelteURL("/join", window.location.origin);
    if (selectedDisplayGroup) {
      url.searchParams.set("display", "projector");
    }
    url.hash = `c=${encodeURIComponent(data.pairing.secret)}`;
    pairingUrl = url.href;
    try {
      pairingQr = await QRCode.toDataURL(pairingUrl, { width: 220, margin: 1 });
    } catch {
      pairingQr = "";
    }
    step = 2;
    startPolling();
  }

  function stopPolling() {
    if (polling) clearInterval(polling);
    polling = undefined;
  }

  function startPolling() {
    stopPolling();
    polling = setInterval(() => void checkPairing(), 2000);
  }

  async function checkPairing() {
    if (!pairingId) return;
    if (pairingExpires && Date.now() >= Date.parse(pairingExpires)) {
      pairingStatus = "expired";
      stopPolling();
      return;
    }
    const response = await fetch(
      `/api/auth/clients/pair/${encodeURIComponent(pairingId)}`,
      { cache: "no-store" },
    );
    if (!response.ok) return;
    const status = (await response.json()) as {
      status: "pending" | "redeemed" | "expired";
      client?: ListedClient["client"];
    };
    pairingStatus = status.status;
    if (status.status === "redeemed" && status.client) {
      pairedClient = status.client;
      stopPolling();
      await completePairing(status.client);
      onComplete();
    } else if (status.status === "expired") {
      stopPolling();
    }
  }

  async function completePairing(client: ListedClient["client"]) {
    if (!selectedDisplayGroup || reconnectClientId) return;
    try {
      const grantResponse = await fetch("/api/auth/grants", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: `client:${client.id}`,
          scope: `display:${client.id}`,
          roles: ["output"],
        }),
      });
      if (!grantResponse.ok) throw new Error("display_grant_failed");
      if (!selectedDisplayGroup || reconnectClientId) return;
      const group = displayGroups.find(
        (candidate) => candidate.id === selectedDisplayGroup,
      );
      if (!group) throw new Error("display_group_not_found");
      const groupResponse = await fetch(
        `/api/display-groups/${encodeURIComponent(group.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayClientIds: [
              ...new Set([...group.displayClientIds, client.id]),
            ],
          }),
        },
      );
      if (!groupResponse.ok) throw new Error("display_group_update_failed");
    } catch {
      error = "pairing_complete_failed";
    }
  }

  function close() {
    stopPolling();
    onClose();
  }

  onMount(() => {
    if (reconnectClientId) {
      void beginPairing();
    } else {
      void Promise.all([loadLibraries(), loadGroupRestrictions()]);
    }
  });

  onDestroy(stopPolling);
</script>

<Drawer
  open={true}
  title={reconnectClientId ? m.reconnectDevice() : m.pairDevice()}
  onClose={close}
>
  {#if step === 1}
    <div class="grid gap-4 p-4">
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {m.devicePairingExplanation()}
      </p>
      <label class="grid gap-1 text-sm">
        <span>{m.deviceLabel()}</span>
        <input
          bind:value={label}
          class="min-h-10 rounded-lg border border-neutral-200 px-3 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>

      <label class="grid gap-1 text-sm">
        <span>{m.showSessionsOnDevice()}</span>
        <select
          bind:value={selectedDisplayGroup}
          class="min-h-10 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">{m.noDisplayGroup()}</option>
          {#each displayGroups as group (group.id)}
            <option value={group.id}>{group.name}</option>
          {/each}
        </select>
      </label>
      <section
        class="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-700"
      >
        {#each libraries as library (library.name)}
          <label class="grid gap-1 text-sm">
            <span>{library.name}</span>
            <select
              value={libraryAccess[library.name] ?? "none"}
              onchange={(event) =>
                (libraryAccess = {
                  ...libraryAccess,
                  [library.name]: event.currentTarget.value as
                    "none" | "viewer" | "editor",
                })}
              class="min-h-9 rounded-lg border border-neutral-200 bg-white px-3 dark:border-neutral-700 dark:bg-neutral-950"
            >
              <option value="none">{m.noAccess()}</option>
              <option value="viewer">{m.rightViewer()}</option>
              <option value="editor">{m.rightEditor()}</option>
            </select>
          </label>
        {/each}
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={canStartSessions} />
          <span>{m.canStartLiveSessions()}</span>
        </label>
        {#if displayGroups.length > 0}
          <fieldset class="grid gap-2">
            <legend class="text-sm font-medium">{m.canCastToGroups()}</legend>
            {#each displayGroups as group (group.id)}
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={castGroups.includes(group.id)}
                  onchange={(event) =>
                    (castGroups = event.currentTarget.checked
                      ? [...castGroups, group.id]
                      : castGroups.filter((id) => id !== group.id))}
                />
                <span>{m.castToGroup({ name: group.name })}</span>
              </label>
            {/each}
          </fieldset>
        {/if}
        <label class="grid gap-1 text-sm">
          <span>{m.memberOfGroups()}</span>
          <SubjectPicker
            kinds={["group"]}
            exclude={memberGroups.map((entry) => entry.subject)}
            placeholder={m.findGroups()}
            disabledReason={(entry) =>
              memberGroupRestrictions.get(entry.subject)}
            onPick={(entry) => (memberGroups = [...memberGroups, entry])}
          />
        </label>
        <div class="flex flex-wrap gap-2">
          {#each memberGroups as entry (entry.subject)}
            <SubjectChip
              entry={memberGroupNames.get(entry.subject) ?? entry}
              onRemove={() =>
                (memberGroups = memberGroups.filter(
                  (group) => group.subject !== entry.subject,
                ))}
            />
          {/each}
        </div>
      </section>
      {#if error}
        <p class="text-sm text-red-700 dark:text-red-300" role="alert">
          {pairingCreateError || m.pairingCreateFailed()}
        </p>
      {/if}
      <div class="flex justify-end">
        <Button variant="primary" onclick={() => void beginPairing()}>
          {m.next()}
        </Button>
      </div>
    </div>
  {:else}
    <div class="grid justify-items-center gap-3 p-4 text-center">
      {#if pairingQr}
        <img src={pairingQr} alt={m.devicePairingQrAlt()} class="h-52 w-52" />
      {/if}
      <code class="max-w-full break-all text-xs">{pairingUrl}</code>
      {#if error}
        <p role="alert" class="text-sm text-red-700 dark:text-red-300">
          {m.pairingCompleteFailed()}
        </p>
      {/if}
      {#if pairingStatus === "pending"}
        <p role="status" class="text-sm">{m.pairingWaiting()}</p>
      {:else if pairingStatus === "expired"}
        <p role="alert" class="text-sm text-amber-800 dark:text-amber-200">
          {m.pairingExpired()}
        </p>
      {:else if pairedClient}
        <p role="status" class="text-sm">
          {m.pairingConnected({
            label: pairedClient.label,
            code: pairedClient.code,
          })}
        </p>
      {/if}
      <div class="flex flex-wrap justify-center gap-2">
        {#if pairingStatus === "pending"}
          <Button onclick={() => (step = 1)}>{m.back()}</Button>
        {/if}
        <Button onclick={close}>{m.close()}</Button>
      </div>
    </div>
  {/if}
</Drawer>
