export function normalizeRepositoryPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/^\/+/u, "");
  if (!trimmed) throw new Error("Repository path cannot be empty");
  if (trimmed.includes("\0") || trimmed.includes("\\")) {
    throw new Error(`Invalid repository path: ${rawPath}`);
  }
  const segments = trimmed.split("/").filter((segment) => segment.length > 0);
  if (!segments.length) throw new Error("Repository path cannot be empty");
  for (const segment of segments) {
    if (
      segment === "." ||
      segment === ".." ||
      segment.toLowerCase() === ".git"
    ) {
      throw new Error(`Invalid repository path segment: ${segment}`);
    }
  }
  return segments.join("/");
}

export function isIgnoredDirectoryName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === ".git" || lower === "node_modules" || name.startsWith(".");
}

export function isIgnoredFileName(name: string): boolean {
  return name !== ".gitkeep" && (name.startsWith(".") || name === "Thumbs.db");
}

export function disambiguateFileName(
  desired: string,
  existing: ReadonlySet<string>,
): string {
  const normalized = normalizeRepositoryPath(desired);
  if (!existing.has(normalized)) return normalized;
  const slash = normalized.lastIndexOf("/");
  const dir = slash >= 0 ? normalized.slice(0, slash + 1) : "";
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let counter = 2;
  while (true) {
    const candidate = `${dir}${stem} (${counter})${ext}`;
    if (!existing.has(candidate)) return candidate;
    counter += 1;
  }
}
