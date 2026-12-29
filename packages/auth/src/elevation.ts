const ELEVATION_EXEMPT_MUTATIONS = new Set([
  "POST /api/auth/login",
  "POST /api/auth/signup",
  "POST /api/auth/logout",
  "POST /api/auth/password/forgot",
  "POST /api/auth/password/reset",
  "POST /api/auth/email/verify",
  "POST /api/auth/me/elevate",
  "POST /api/auth/invites/preview",
  "POST /api/auth/invites/redeem",
  "POST /api/auth/passes/preview",
  "POST /api/auth/passes/redeem",
  "POST /api/auth/devices/pair/preview",
  "POST /api/auth/devices/pair/redeem",
  "POST /api/auth/ui/join-info",
  "POST /api/auth/ui/resolve-join",
  "PATCH /api/auth/device",
  "DELETE /api/auth/device",
  "DELETE /api/auth/pass",
]);

export function authMutationRequiresElevation(
  method: string,
  pathname: string,
): boolean {
  return (
    pathname.startsWith("/api/auth/") &&
    method !== "GET" &&
    method !== "HEAD" &&
    !ELEVATION_EXEMPT_MUTATIONS.has(`${method} ${pathname}`)
  );
}
