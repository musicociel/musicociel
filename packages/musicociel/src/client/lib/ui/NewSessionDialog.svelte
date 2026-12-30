<script lang="ts">
  import { goto } from "$app/navigation";
  import { appBaseUrl } from "../api.js";
  import { isLocalLibraryId } from "../local-repositories.js";
  import * as m from "../paraglide/messages.js";
  import { newSessionLink, type NewSessionRequest } from "../session-links.js";
  import Button from "@musicociel/ui/Button.svelte";
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import Modal from "@musicociel/ui/Modal.svelte";
  import SegmentedControl from "@musicociel/ui/SegmentedControl.svelte";

  interface Props {
    request: NewSessionRequest;
    canStartRemote: boolean;
    canStartLocal: boolean;
    onClose: () => void;
  }

  let { request, canStartRemote, canStartLocal, onClose }: Props = $props();
  const initialTitle = () => request.title ?? "";
  const initialLocal = () => request.local;
  let title = $state(initialTitle());
  let local = $state(initialLocal());
  const chooseType = $derived(canStartRemote && canStartLocal);
  const effectiveLocal = $derived(
    chooseType ? local : canStartLocal ? true : false,
  );
  const sessionTypeOptions = $derived.by(() => [
    ...(canStartRemote ? [{ value: "remote", label: m.remoteSession() }] : []),
    ...(canStartLocal ? [{ value: "local", label: m.localSession() }] : []),
  ]);
  const copiesLocalSongs = $derived(
    !effectiveLocal &&
      Boolean(request.setlist) &&
      isLocalLibraryId(request.library),
  );

  function create(event: Event) {
    event.preventDefault();
    const target = newSessionLink(appBaseUrl(), {
      ...request,
      local: effectiveLocal,
      title,
    });
    onClose();
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    void goto(target);
  }
</script>

<Modal title={m.newSession()} {onClose}>
  <form class="grid gap-4" onsubmit={create}>
    {#if sessionTypeOptions.length}
      <div class="grid min-w-0 gap-1">
        <span
          class="text-xs font-medium text-neutral-600 dark:text-neutral-300"
        >
          {m.sessionType()}
        </span>
        <SegmentedControl
          ariaLabel={m.sessionType()}
          options={sessionTypeOptions}
          value={effectiveLocal ? "local" : "remote"}
          onChange={(value) => (local = value === "local")}
        />
      </div>
    {/if}
    {#if copiesLocalSongs}
      <p class="text-sm text-neutral-600 dark:text-neutral-300">
        {m.remoteSessionCopiesLocalSetlist()}
      </p>
    {/if}
    <Field label={m.sessionName()}>
      <input
        class={inputClass}
        type="text"
        maxlength="100"
        placeholder={m.optional()}
        bind:value={title}
      />
    </Field>
    <div class="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" onclick={onClose}>{m.cancel()}</Button>
      <Button
        type="submit"
        variant="primary"
        disabled={!canStartRemote && !canStartLocal}
      >
        {m.createSession()}
      </Button>
    </div>
  </form>
</Modal>
