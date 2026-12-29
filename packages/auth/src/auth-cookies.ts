export const DEVICE_COOKIE_NAME = "musicociel_device";
export const PASS_COOKIE_NAME = "musicociel_pass";

export function formatAuthCookie(
  name: string,
  value: string,
  options: { maxAge?: number; secure?: boolean } = {},
): string {
  const parts = [`${name}=${value}`, "HttpOnly", "SameSite=Lax", "Path=/"];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearPassCookieHeader(
  options: { secure?: boolean } = {},
): string {
  return formatAuthCookie(PASS_COOKIE_NAME, "", { maxAge: 0, ...options });
}
