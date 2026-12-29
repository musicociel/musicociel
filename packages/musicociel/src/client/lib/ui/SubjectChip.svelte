<script lang="ts">
  import {
    Copy,
    Globe,
    MonitorSmartphone,
    User,
    Users,
    X,
  } from "@lucide/svelte";
  import type { DirectoryEntry } from "@musicociel/auth";
  import * as m from "../paraglide/messages.js";
  import { formatDirectoryDetails } from "../directory-details.js";

  interface Props {
    entry: DirectoryEntry;
    onRemove?: () => void;
  }

  let { entry, onRemove }: Props = $props();
  const details = $derived(formatDirectoryDetails(entry.details));
  const displayName = $derived(
    entry.kind === "anonymous" ? m.everyonePublic() : entry.name,
  );
  const kindLabel = $derived(
    entry.kind === "user"
      ? m.subjectKindUser()
      : entry.kind === "group"
        ? m.subjectKindGroup()
        : entry.kind === "device"
          ? m.subjectKindDevice()
          : m.subjectKindPublic(),
  );
  const Icon = $derived(
    entry.kind === "user"
      ? User
      : entry.kind === "group"
        ? Users
        : entry.kind === "device"
          ? MonitorSmartphone
          : Globe,
  );

  function copyId() {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(entry.subject);
    }
  }
</script>

<span
  class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
>
  <Icon size={14} aria-hidden="true" />
  <span class="min-w-0 truncate font-medium">{displayName}</span>
  <span class="shrink-0 text-neutral-500">{kindLabel}</span>
  {#if details}
    <span class="min-w-0 truncate text-neutral-500">{details}</span>
  {/if}
  <button
    type="button"
    class="inline-flex shrink-0 items-center rounded p-0.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
    aria-label={m.copyId()}
    title={m.copyId()}
    onclick={copyId}
  >
    <Copy size={13} aria-hidden="true" />
  </button>
  {#if onRemove}
    <button
      type="button"
      class="inline-flex shrink-0 items-center rounded p-0.5 text-neutral-500 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950"
      aria-label={m.removeSubject({ name: displayName })}
      title={m.removeSubject({ name: displayName })}
      onclick={onRemove}
    >
      <X size={13} aria-hidden="true" />
    </button>
  {/if}
</span>
