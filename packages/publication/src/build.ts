import { createHash } from "node:crypto";
import type { Publication, PublicationFile } from "./index.js";

export function buildPublication(
  files: Array<{ path: string; content: Uint8Array | string; lfs?: boolean }>,
  version: string,
  options: { generated?: string; base?: string; index?: string } = {},
): Publication {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(version))
    throw new Error("Publication version must be a full Git object id");
  const entries: PublicationFile[] = files
    .map(({ path, content, lfs }) => {
      const bytes =
        typeof content === "string"
          ? Buffer.from(content)
          : Buffer.from(content);
      return {
        path,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.byteLength,
        ...(lfs ? { lfs: true } : {}),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  return {
    format: 1,
    version,
    generated: options.generated ?? new Date().toISOString(),
    files: entries,
    ...(options.base !== undefined
      ? {
          base:
            options.base && !options.base.endsWith("/")
              ? `${options.base}/`
              : options.base,
        }
      : {}),
    ...(options.index ? { index: options.index } : {}),
  };
}
