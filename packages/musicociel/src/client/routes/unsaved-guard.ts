import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
import { onMount } from "svelte";
import { confirmAction } from "#lib/confirm.svelte";
import * as m from "#lib/paraglide/messages.js";

type Target = Parameters<Parameters<typeof beforeNavigate>[0]>[0]["to"];

// Shared by the guards of nested pages so that only one of them asks.
let discarding = false;
let asking = false;

export function installUnsavedGuard(
  isDirty: () => boolean,
  message: string,
  shouldSkip: (to?: Target) => boolean = () => false,
) {
  afterNavigate(() => {
    discarding = false;
  });

  beforeNavigate((navigation) => {
    if (
      discarding ||
      !isDirty() ||
      navigation.willUnload ||
      shouldSkip(navigation.to)
    )
      return;
    navigation.cancel();
    if (asking) return;
    asking = true;
    const { type, to } = navigation;
    const delta = type === "popstate" ? navigation.delta : undefined;
    void confirmAction({
      title: m.unsavedChanges(),
      message,
      confirmLabel: m.discardChanges(),
    }).then(async (confirmed) => {
      asking = false;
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
