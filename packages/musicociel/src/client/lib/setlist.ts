import {
  addEntry,
  createSetlist,
  formatLibraryReference,
  InvalidSetlistCapoError,
  moveEntry,
  parseSetlist,
  removeEntry,
  resolveReference,
  updateEntry,
  updateSetlistTitle,
} from "@musicociel/format";
import type { Setlist, SetlistEntry } from "@musicociel/format";
import { parse } from "@musicociel/plain-yaml";
import {
  isInlinePlanEntry,
  isLibraryPlanEntry,
  type SessionPlanEntry,
} from "../../protocol/index.js";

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
    if (!isRecord(value) || typeof value.id !== "string") {
      throw new Error("Invalid setlist entry");
    }
    if (
      typeof value.extends !== "string" ||
      value.extends.startsWith("lib://")
    ) {
      return current;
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

export function canStartSetlistSession(options: {
  creating: boolean;
  dirty: boolean;
  parseError: string;
  loading: boolean;
  loadError: string;
}): boolean {
  return (
    !options.creating &&
    !options.dirty &&
    !options.parseError &&
    !options.loading &&
    !options.loadError
  );
}

export function renameSetlist(source: string, title: string): string {
  return updateSetlistTitle(source, title);
}

export function setlistFromSessionPlan(options: {
  title: string;
  targetLibrary: string;
  targetSetlistPath: string;
  plan: readonly SessionPlanEntry[];
  inlineForLocal?: Record<
    string,
    { type: "chordpro" | "opensong"; content: string }
  >;
}): string {
  const normalizedTarget = normalizeSetlistPath(options.targetSetlistPath);
  const entries: Array<Omit<SetlistEntry, "id"> & { id?: string }> = [];
  for (const item of options.plan) {
    if (isInlinePlanEntry(item)) {
      entries.push({
        id: item.id,
        leadsheet: item.leadsheet,
        ...(item.title ? { title: item.title } : {}),
        ...(item.key ? { key: item.key } : {}),
        ...(item.capo !== undefined ? { capo: item.capo } : {}),
        ...(item.comment ? { comment: item.comment } : {}),
      });
      continue;
    }
    if (!isLibraryPlanEntry(item)) continue;
    const inlineOverride =
      options.inlineForLocal?.[`${item.library}\0${item.path}`];
    if (inlineOverride) {
      entries.push({
        id: item.id,
        leadsheet: inlineOverride,
        ...(item.title ? { title: item.title } : {}),
        ...(item.key ? { key: item.key } : {}),
        ...(item.capo !== undefined ? { capo: item.capo } : {}),
        ...(item.comment ? { comment: item.comment } : {}),
      });
      continue;
    }
    const extendsRef =
      item.library === options.targetLibrary
        ? referenceForSong(normalizedTarget, item.path)
        : formatLibraryReference(item.library, item.path);
    entries.push({
      id: item.id,
      extends: extendsRef,
      ...(item.title ? { title: item.title } : {}),
      ...(item.key ? { key: item.key } : {}),
      ...(item.capo !== undefined ? { capo: item.capo } : {}),
      ...(item.comment ? { comment: item.comment } : {}),
    });
  }
  return createSetlist({
    title: options.title.trim() || "Setlist",
    entries,
  });
}
