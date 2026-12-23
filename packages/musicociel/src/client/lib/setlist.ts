import {
  addEntry,
  InvalidSetlistCapoError,
  moveEntry,
  parseSetlist,
  removeEntry,
  resolveReference,
  updateEntry,
} from "@musicociel/format";
import type { Setlist, SetlistEntry } from "@musicociel/format";
import { parse } from "@musicociel/plain-yaml";

export { InvalidSetlistCapoError };
export class InvalidSetlistPathError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeSetlistPath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) throw new InvalidSetlistPathError();
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

export function appendSong(
  source: string,
  entry: Omit<SetlistEntry, "id"> & { id?: string },
): string {
  return addEntry(source, entry);
}

export function deleteSong(source: string, id: string): string {
  return removeEntry(source, id);
}

export function reorderSong(source: string, id: string, index: number): string {
  return moveEntry(source, id, index);
}

export function editSong(
  source: string,
  id: string,
  updates: Partial<Omit<SetlistEntry, "id">>,
): string {
  return updateEntry(source, id, updates);
}

export function referenceForSong(
  setlistPath: string,
  songPath: string,
): string {
  const from = normalizeSetlistPath(setlistPath).split("/").slice(0, -1);
  const to = normalizeSetlistPath(songPath).split("/");
  while (from.length && to.length && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return [...from.map(() => ".."), ...to].join("/");
}

export function relocateSetlistReferences(
  source: string,
  oldSetlistPath: string,
  newSetlistPath: string,
): string {
  const normalizedOldPath = normalizeSetlistPath(oldSetlistPath);
  const normalizedNewPath = normalizeSetlistPath(newSetlistPath);
  const value = parse<unknown>(source);
  if (!isRecord(value) || !Array.isArray(value.entries)) {
    throw new Error("Invalid setlist entries");
  }
  return value.entries.reduce((current, value) => {
    if (
      !isRecord(value) ||
      typeof value.id !== "string" ||
      typeof value.extends !== "string"
    ) {
      throw new Error("Invalid setlist entry");
    }
    const resolvedPath = normalizeSetlistPath(
      resolveReference(normalizedOldPath, value.extends),
    );
    const nextReference = referenceForSong(normalizedNewPath, resolvedPath);
    return updateEntry(current, value.id, { extends: nextReference });
  }, source);
}

export function newSetlistPath(
  existingPaths: readonly string[],
  date = new Date(),
): string {
  const directory = `setlists/${date.toISOString().slice(0, 10)}`;
  const existing = new Set(existingPaths.map(normalizeSetlistPath));
  let counter = 1;
  let candidate = `${directory}-${counter}.musicociel`;
  while (existing.has(candidate)) {
    counter++;
    candidate = `${directory}-${counter}.musicociel`;
  }
  return candidate;
}

export function parseSetlistDraft(source: string): Setlist {
  const setlist = parseSetlist(source);
  for (const entry of setlist.entries) {
    if (
      entry.capo !== undefined &&
      (!Number.isInteger(entry.capo) || entry.capo < -11 || entry.capo > 11)
    ) {
      throw new InvalidSetlistCapoError();
    }
  }
  return setlist;
}

export function canStartSetlistSession(
  creating: boolean,
  dirty: boolean,
  parseError: string,
): boolean {
  return !creating && !dirty && !parseError;
}
