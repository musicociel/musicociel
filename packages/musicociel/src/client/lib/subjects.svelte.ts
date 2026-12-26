import type { DirectoryEntry } from "@musicociel/auth";

const subjectCache = $state(new Map<string, DirectoryEntry>());

export async function resolveSubjects(
  subjects: readonly string[],
): Promise<Map<string, DirectoryEntry>> {
  const missing: string[] = [];
  const seen = Object.create(null) as Record<string, true>;
  for (const subject of subjects) {
    if (seen[subject]) continue;
    seen[subject] = true;
    if (!subjectCache.has(subject)) missing.push(subject);
  }
  for (let offset = 0; offset < missing.length; offset += 200) {
    const batch = missing.slice(offset, offset + 200);
    const query = encodeURIComponent(batch.join(","));
    const response = await fetch(`/api/auth/directory?subjects=${query}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("directory_request_failed");
    const data = (await response.json()) as { items: DirectoryEntry[] };
    for (const entry of data.items) subjectCache.set(entry.subject, entry);
  }
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- This is a lookup result, not reactive state.
  const entries = $state(new Map<string, DirectoryEntry>());
  for (const subject of subjects) {
    entries.set(
      subject,
      subjectCache.get(subject) ?? {
        subject,
        kind: subject.startsWith("user:")
          ? "user"
          : subject.startsWith("group:")
            ? "group"
            : subject.startsWith("client:")
              ? "client"
              : "anonymous",
        name: subject === "anonymous" ? "Everyone (public)" : "Unknown",
      },
    );
  }
  return entries;
}

export function invalidateSubjects(): void {
  subjectCache.clear();
}
