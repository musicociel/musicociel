import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
import { onMount } from "svelte";
import { confirmAction } from "#lib/confirm.svelte";
import * as m from "#lib/paraglide/messages.js";

export function installUnsavedGuard(
  isDirty: () => boolean,
  message: string,
  shouldSkip: () => boolean = () => false,
) {
  let discarding = false;

  afterNavigate(() => {
    discarding = false;
  });

  beforeNavigate((navigation) => {
    if (discarding || !isDirty() || navigation.willUnload || shouldSkip())
      return;
    navigation.cancel();
    const { type, to } = navigation;
    const delta = type === "popstate" ? navigation.delta : undefined;
    void confirmAction({
      title: m.unsavedChanges(),
      message,
      confirmLabel: m.discardChanges(),
    }).then(async (confirmed) => {
      if (!confirmed || !to) return;
      discarding = true;
      if (delta) history.go(delta);
      // eslint-disable-next-line svelte/no-navigation-without-resolve
      else await goto(to.url);
    });
  });

  onMount(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty() || shouldSkip()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  });
}
