import { beforeNavigate } from "$app/navigation";
import { onMount } from "svelte";

export function installUnsavedGuard(
  isDirty: () => boolean,
  message: string,
  shouldSkip: () => boolean = () => false,
) {
  beforeNavigate((navigation) => {
    if (!isDirty() || navigation.willUnload || shouldSkip()) return;
    if (!window.confirm(message)) navigation.cancel();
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
