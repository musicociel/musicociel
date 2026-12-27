const RETURN_TO_BASE = "https://musicociel.invalid";

export function safeSameOriginUrl(
  returnTo: string | null | undefined,
): string | undefined {
  if (!returnTo || returnTo.length > 2048) return undefined;
  if (!/^\/(?:[^/\\]|$)/u.test(returnTo)) return undefined;
  if (/[\p{Cc}\\]/u.test(returnTo)) return undefined;

  try {
    const target = new URL(returnTo, RETURN_TO_BASE);
    if (target.origin !== RETURN_TO_BASE || target.pathname.startsWith("//")) {
      return undefined;
    }
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return undefined;
  }
}
