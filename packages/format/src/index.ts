import { edit, parse } from "@musicociel/plain-yaml";

export interface SetlistEntry {
  id: string;
  extends: string;
  title?: string;
  key?: string;
  capo?: number;
  comment?: string;
}

export interface Setlist {
  format: "musicociel/1";
  type: "setlist";
  title: string;
  date?: string;
  entries: SetlistEntry[];
}

export class InvalidSetlistCapoError extends Error {
  constructor() {
    super("Setlist capo must be an integer from -11 to 11");
    this.name = "InvalidSetlistCapoError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSetlist(value: unknown): asserts value is Setlist {
  if (
    !isRecord(value) ||
    value.format !== "musicociel/1" ||
    value.type !== "setlist" ||
    typeof value.title !== "string" ||
    !Array.isArray(value.entries)
  ) {
    throw new Error("Invalid musicociel setlist");
  }
  const ids = new Set<string>();
  for (const entry of value.entries) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      typeof entry.extends !== "string"
    )
      throw new Error("Invalid setlist entry");
    if (ids.has(entry.id))
      throw new Error(`Duplicate setlist entry id: ${entry.id}`);
    ids.add(entry.id);
    if (
      entry.extends.includes("\0") ||
      entry.extends.startsWith("/") ||
      /^[a-zA-Z]:(?:$|\/)/.test(entry.extends) ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(entry.extends) ||
      entry.extends
        .split("/")
        .some((segment) => segment.toLowerCase() === ".git") ||
      entry.extends.includes("\\")
    ) {
      throw new Error("Setlist references must be relative paths");
    }
    if (entry.title !== undefined && typeof entry.title !== "string")
      throw new Error("Setlist entry title must be a string");
    if (entry.key !== undefined && typeof entry.key !== "string")
      throw new Error("Setlist entry key must be a string");
    if (entry.comment !== undefined && typeof entry.comment !== "string")
      throw new Error("Setlist entry comment must be a string");
    if (
      entry.capo !== undefined &&
      (typeof entry.capo !== "number" ||
        !Number.isInteger(entry.capo) ||
        entry.capo < -11 ||
        entry.capo > 11)
    )
      throw new InvalidSetlistCapoError();
  }
}

export function parseSetlist(text: string): Setlist {
  const value = parse<unknown>(text);
  assertSetlist(value);
  return value;
}

export function isSetlist(text: string): boolean {
  try {
    const value = parse<unknown>(text);
    return isRecord(value) && value.type === "setlist";
  } catch {
    return false;
  }
}

export function newEntryId(): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(36).padStart(2, "0"))
    .join("")
    .slice(0, 10);
}

function entriesNode(doc: any): any[] {
  const node = doc.get("entries", true);
  if (!node || !Array.isArray(node.items))
    throw new Error("Setlist entries must be a YAML sequence");
  return node.items;
}

export function addEntry(
  text: string,
  entry: Omit<SetlistEntry, "id"> & { id?: string },
  index?: number,
): string {
  return edit(text, (doc) => {
    const items = entriesNode(doc);
    const existing = new Set(items.map((item: any) => item.get("id")));
    const explicitId = entry.id?.trim() ? entry.id : undefined;
    if (explicitId !== undefined && existing.has(explicitId))
      throw new Error(`Setlist entry id already exists: ${explicitId}`);
    let id = explicitId ?? newEntryId();
    while (explicitId === undefined && existing.has(id)) id = newEntryId();
    const value = { ...entry, id };
    const at =
      index === undefined
        ? items.length
        : Math.max(0, Math.min(index, items.length));
    items.splice(at, 0, doc.createNode(value));
  });
}

export function removeEntry(text: string, id: string): string {
  return edit(text, (doc) => {
    const items = entriesNode(doc);
    const index = items.findIndex((item: any) => item.get("id") === id);
    if (index >= 0) items.splice(index, 1);
  });
}

export function moveEntry(text: string, id: string, index: number): string {
  return edit(text, (doc) => {
    const items = entriesNode(doc);
    const from = items.findIndex((item: any) => item.get("id") === id);
    if (from < 0) throw new Error(`Unknown setlist entry: ${id}`);
    const [item] = items.splice(from, 1);
    items.splice(Math.max(0, Math.min(index, items.length)), 0, item);
  });
}

export function updateEntry(
  text: string,
  id: string,
  updates: Partial<Omit<SetlistEntry, "id">>,
): string {
  return edit(text, (doc) => {
    const items = entriesNode(doc);
    const item = items.find((value: any) => value.get("id") === id);
    if (!item) throw new Error(`Unknown setlist entry: ${id}`);
    for (const [key, value] of Object.entries(updates)) {
      if (value === undefined) item.delete(key);
      else item.set(key, value);
    }
  });
}

export function resolveReference(fromPath: string, ref: string): string {
  if (ref.startsWith("lib://"))
    throw new Error("lib:// references are not supported in v0.1");
  if (
    fromPath.startsWith("/") ||
    fromPath.includes("\\") ||
    fromPath.includes("\0")
  )
    throw new Error("Setlist path must be repository-relative");
  if (
    ref.includes("\0") ||
    ref.startsWith("/") ||
    /^[a-zA-Z]:(?:$|\/)/.test(ref) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(ref) ||
    ref.includes("\\")
  )
    throw new Error("Only relative repository paths are supported");
  const segments = [...fromPath.split("/").slice(0, -1), ...ref.split("/")];
  const resolved: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length === 0)
        throw new Error("Reference escapes the repository");
      resolved.pop();
    } else {
      if (segment.toLowerCase() === ".git")
        throw new Error("References into .git are not allowed");
      resolved.push(segment);
    }
  }
  if (!resolved.length)
    throw new Error("Reference resolves to the repository root");
  return resolved.join("/");
}
