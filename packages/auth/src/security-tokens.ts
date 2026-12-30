import { randomBytes } from "node:crypto";

export const SECURITY_TOKEN_BYTES = 48;

export function randomSecurityToken(): string {
  return randomBytes(SECURITY_TOKEN_BYTES).toString("base64url");
}
