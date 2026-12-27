export const LFS_POINTER_VERSION = "https://git-lfs.github.com/spec/v1";
export const LFS_MEDIA_TYPE = "application/vnd.git-lfs+json";
export const LFS_MAX_POINTER_BYTES = 1024;

export interface LfsPointer {
  oid: string;
  size: number;
}

const OID_PATTERN = /^[0-9a-f]{64}$/u;
const EXT_KEY_PATTERN = /^ext-\d+-[a-z0-9.-]+$/u;

export function isLfsOid(value: string): boolean {
  return OID_PATTERN.test(value);
}

export function parseLfsPointer(
  input: Uint8Array | string,
): LfsPointer | undefined {
  let text: string;
  if (typeof input === "string") {
    if (input.length === 0 || input.length > LFS_MAX_POINTER_BYTES) {
      return undefined;
    }
    text = input;
  } else {
    if (input.byteLength === 0 || input.byteLength > LFS_MAX_POINTER_BYTES) {
      return undefined;
    }
    for (let i = 0; i < input.byteLength; i += 1) {
      if (input[i] === 0) return undefined;
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(input);
    } catch {
      return undefined;
    }
  }

  if (text.includes("\0") || text.includes("\r")) return undefined;
  const rawLines = text.split("\n");
  if (rawLines.at(-1) === "") rawLines.pop();
  if (rawLines.length < 3) return undefined;
  if (rawLines[0] !== `version ${LFS_POINTER_VERSION}`) return undefined;

  let oid: string | undefined;
  let size: number | undefined;
  for (let i = 1; i < rawLines.length; i += 1) {
    const line = rawLines[i]!;
    const space = line.indexOf(" ");
    if (space <= 0) return undefined;
    const key = line.slice(0, space);
    const value = line.slice(space + 1);
    if (!value) return undefined;
    if (key === "oid") {
      if (oid !== undefined || !value.startsWith("sha256:")) return undefined;
      const hash = value.slice("sha256:".length);
      if (!isLfsOid(hash)) return undefined;
      oid = hash;
    } else if (key === "size") {
      if (size !== undefined || !/^(?:0|[1-9]\d*)$/u.test(value)) {
        return undefined;
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < 0) return undefined;
      size = parsed;
    } else if (!EXT_KEY_PATTERN.test(key)) {
      return undefined;
    }
  }
  if (oid === undefined || size === undefined) return undefined;
  return { oid, size };
}

export function formatLfsPointer(pointer: LfsPointer): string {
  if (!isLfsOid(pointer.oid)) {
    throw new Error("Invalid LFS object id");
  }
  if (!Number.isSafeInteger(pointer.size) || pointer.size < 0) {
    throw new Error("Invalid LFS object size");
  }
  return `version ${LFS_POINTER_VERSION}\noid sha256:${pointer.oid}\nsize ${pointer.size}\n`;
}

export function ensureGitattributesLfs(
  existing: string | undefined,
  patterns: readonly string[],
): { content: string; changed: boolean } {
  const base = existing ?? "";
  const lines = base
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const tracked = new Set<string>();
  for (const line of lines) {
    const parts = line.split(/\s+/u);
    if (parts.length >= 2 && parts.includes("filter=lfs")) {
      tracked.add(parts[0]!);
    }
  }
  const missing: string[] = [];
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern || tracked.has(pattern)) continue;
    tracked.add(pattern);
    missing.push(`${pattern} filter=lfs diff=lfs merge=lfs -text`);
  }
  if (!missing.length) {
    return { content: base, changed: false };
  }
  const prefix = base && !base.endsWith("\n") ? `${base}\n` : base;
  return {
    content: `${prefix}${missing.join("\n")}\n`,
    changed: true,
  };
}
