export function appLink(
  base: string,
  route: string,
  params?: Record<string, string>,
): string {
  if (!route.startsWith("/")) throw new Error("App route must start with /");
  const normalizedBase = base.replace(/\/+$/u, "");
  const path = `${normalizedBase}/#${route}`;
  const query = params ? new URLSearchParams(params).toString() : "";
  return query ? `${path}#${query}` : path;
}

export function appLinkParams(hash: string): URLSearchParams {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!fragment.startsWith("/")) return new URLSearchParams(fragment);
  const paramsStart = fragment.indexOf("#");
  return new URLSearchParams(
    paramsStart === -1 ? "" : fragment.slice(paramsStart + 1),
  );
}

export function setAppLinkParam(
  hash: string,
  name: string,
  value: string | undefined,
): string {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  const hashRouter = fragment.startsWith("/");
  const paramsStart = hashRouter ? fragment.indexOf("#") : -1;
  const route = hashRouter
    ? paramsStart === -1
      ? hash
      : hash.slice(0, paramsStart + 1)
    : "";
  const params = appLinkParams(hash);
  if (value === undefined) params.delete(name);
  else params.set(name, value);
  const query = params.toString();
  if (!query) return route;
  return hashRouter ? `${route}#${query}` : `#${query}`;
}
