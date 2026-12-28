<script lang="ts">
  import { goto } from "$app/navigation";
  import { appBaseUrl } from "../api.js";
  import * as m from "../paraglide/messages.js";
  import { newSessionLink, type NewSessionRequest } from "../session-links.js";
  import Button from "./Button.svelte";
  import Field from "./Field.svelte";
  import { inputClass } from "./field-classes.js";
  import Modal from "./Modal.svelte";

  interface Props {
    request: NewSessionRequest;
    onClose: () => void;
  }

  let { request, onClose }: Props = $props();
  let title = $derived(request.title ?? "");

  function create(event: Event) {
    event.preventDefault();
    const target = newSessionLink(appBaseUrl(), { ...request, title });
    onClose();
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    void goto(target);
  }
</script>

<Modal title={m.newSession()} {onClose}>
  <form class="grid gap-4" onsubmit={create}>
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
      <Button type="submit" variant="primary">{m.createSession()}</Button>
    </div>
  </form>
</Modal>
