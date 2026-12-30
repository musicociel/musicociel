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
  const paramsStart = hash.indexOf("#", 1);
  return new URLSearchParams(
    paramsStart === -1 ? "" : hash.slice(paramsStart + 1),
  );
}

export function setAppLinkParam(
  hash: string,
  name: string,
  value: string | undefined,
): string {
  const paramsStart = hash.indexOf("#", 1);
  const route = paramsStart === -1 ? hash : hash.slice(0, paramsStart);
  const params = appLinkParams(hash);
  if (value === undefined) params.delete(name);
  else params.set(name, value);
  const query = params.toString();
  return query ? `${route}#${query}` : route;
}
