import { createHash, randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PeerConfig } from "../src/server/config.js";

export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/** Settings of a primary that accepts the given venues, as `{ id: token }`. */
export const primaryPeer = (
  venues: Record<string, string>,
  allowedIps?: string[],
): PeerConfig => ({
  role: "primary",
  id: "vps",
  peers: Object.entries(venues).map(([id, token]) => ({
    id,
    tokenHash: hashToken(token),
    ...(allowedIps ? { allowedIps } : {}),
  })),
});

export async function writeCookieSecret(dir: string): Promise<string> {
  const path = join(dir, "shared-cookie-secret");
  await writeFile(path, randomBytes(32).toString("hex"));
  return path;
}
