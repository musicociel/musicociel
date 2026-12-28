import { afterNavigate, goto } from "$app/navigation";

/** Leaves a sub-page through browser history when it was opened from its parent. */
export function useReturnToParent(
  parentRouteId: string,
  parentHref: () => string,
): () => void {
  let cameFromParent = false;
  afterNavigate(({ from, type }) => {
    if (type !== "enter") cameFromParent = from?.route.id === parentRouteId;
  });
  return () => {
    if (cameFromParent) history.back();
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    else void goto(parentHref(), { replaceState: true });
  };
}
