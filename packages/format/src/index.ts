import { edit, parse } from "@musicociel/plain-yaml";

export type InlineLeadsheetType = "chordpro" | "opensong";

export interface InlineLeadsheet {
  type: InlineLeadsheetType;
  content: string;
}

/**
 * Shared song-reference fields: `extends` is the only external file
 * reference (a song file or another arrangement), while `leadsheet` is
 * embedded song content only — never a path. Both may be present together:
 * `extends` selects the prototype/base and explicit fields override
 * inherited ones field by field.
 */
export interface SongReference {
  extends?: string;
  leadsheet?: InlineLeadsheet;
  title?: string;
  key?: string;
  capo?: number;
}

export interface SetlistEntry extends SongReference {
  id: string;
  comment?: string;
}

export interface Setlist {
  format: "musicociel/1";
  type: "setlist";
  title: string;
  date?: string;
  entries: SetlistEntry[];
}

export interface ArrangementClip {
  id: string;
  start: number;
  trimStart: number;
  duration: number;
}

export interface ArrangementTrack {
  id: string;
  name: string;
  file: string;
  type?: "audio";
  offset?: number;
  gain?: number;
  pan?: number;
  clips?: ArrangementClip[];
}

export interface ArrangementMarker {
  time: number;
  position: {
    section: number;
  };
}

export interface Arrangement extends SongReference {
  format: "musicociel/1";
  type?: "arrangement";
  tracks?: ArrangementTrack[];
  markers?: ArrangementMarker[];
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

function assertRelativeRepoPath(value: string, label: string): void {
  if (
    !value ||
    value.includes("\0") ||
    value.startsWith("/") ||
    /^[a-zA-Z]:(?:$|\/)/.test(value) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value) ||
    value.split("/").some((segment) => segment.toLowerCase() === ".git") ||
    value.includes("\\")
  ) {
    throw new Error(`${label} must be a relative path`);
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function assertExternalReference(ref: unknown, label: string): void {
  if (typeof ref !== "string") throw new Error(`${label} must be a string`);
  if (ref.startsWith("lib://")) {
    parseLibraryReference(ref);
    return;
  }
  assertRelativeRepoPath(ref, label);
}

function assertCapoValue(capo: unknown): void {
  if (
    typeof capo !== "number" ||
    !Number.isInteger(capo) ||
    capo < -11 ||
    capo > 11
  ) {
    throw new InvalidSetlistCapoError();
  }
}

function assertSongReferenceFields(
  value: Record<string, unknown>,
  label: string,
): void {
  if (value.extends !== undefined) {
    assertExternalReference(value.extends, `${label} extends`);
  }
  if (value.leadsheet !== undefined && !isInlineLeadsheet(value.leadsheet)) {
    throw new Error(`${label} leadsheet must be an inline leadsheet`);
  }
  if (value.title !== undefined && typeof value.title !== "string") {
    throw new Error(`${label} title must be a string`);
  }
  if (value.key !== undefined && typeof value.key !== "string") {
    throw new Error(`${label} key must be a string`);
  }
  if (value.capo !== undefined) {
    assertCapoValue(value.capo);
  }
}

function assertArrangement(value: unknown): asserts value is Arrangement {
  if (!isRecord(value) || value.format !== "musicociel/1") {
    throw new Error("Invalid musicociel arrangement");
  }
  if (value.type !== undefined && value.type !== "arrangement") {
    throw new Error("Not a musicociel arrangement");
  }
  assertSongReferenceFields(value, "Arrangement");
  if (value.tracks !== undefined) {
    if (!Array.isArray(value.tracks)) {
      throw new Error("Arrangement tracks must be an array");
    }
    const trackIds = new Set<string>();
    for (const track of value.tracks) {
      if (
        !isRecord(track) ||
        typeof track.id !== "string" ||
        !track.id.trim() ||
        typeof track.name !== "string" ||
        typeof track.file !== "string"
      ) {
        throw new Error("Invalid arrangement track");
      }
      if (trackIds.has(track.id)) {
        throw new Error(`Duplicate arrangement track id: ${track.id}`);
      }
      trackIds.add(track.id);
      assertRelativeRepoPath(track.file, "Arrangement track file");
      if (track.type !== undefined && track.type !== "audio") {
        throw new Error("Unsupported arrangement track type");
      }
      if (track.offset !== undefined && !isFiniteNumber(track.offset)) {
        throw new Error("Arrangement track offset must be a finite number");
      }
      if (
        track.gain !== undefined &&
        (!isFiniteNumber(track.gain) || track.gain < 0 || track.gain > 2)
      ) {
        throw new Error("Arrangement track gain must be between 0 and 2");
      }
      if (
        track.pan !== undefined &&
        (!isFiniteNumber(track.pan) || track.pan < -1 || track.pan > 1)
      ) {
        throw new Error("Arrangement track pan must be between -1 and 1");
      }
      if (track.clips !== undefined) {
        if (!Array.isArray(track.clips)) {
          throw new Error("Arrangement track clips must be an array");
        }
        const clipIds = new Set<string>();
        for (const clip of track.clips) {
          if (
            !isRecord(clip) ||
            typeof clip.id !== "string" ||
            !clip.id.trim() ||
            !isFiniteNumber(clip.start) ||
            !isFiniteNumber(clip.trimStart) ||
            clip.trimStart < 0 ||
            !isFiniteNumber(clip.duration) ||
            clip.duration <= 0
          ) {
            throw new Error("Invalid arrangement track clip");
          }
          if (clipIds.has(clip.id)) {
            throw new Error(`Duplicate arrangement clip id: ${clip.id}`);
          }
          clipIds.add(clip.id);
        }
      }
    }
  }
  if (value.markers !== undefined) {
    if (!Array.isArray(value.markers)) {
      throw new Error("Arrangement markers must be an array");
    }
    for (const marker of value.markers) {
      if (
        !isRecord(marker) ||
        !isFiniteNumber(marker.time) ||
        marker.time < 0 ||
        !isRecord(marker.position) ||
        typeof marker.position.section !== "number" ||
        !Number.isInteger(marker.position.section) ||
        marker.position.section < 0
      ) {
        throw new Error("Invalid arrangement marker");
      }
    }
  }
}

export function parseArrangement(text: string): Arrangement {
  const value = parse<unknown>(text);
  assertArrangement(value);
  return value;
}

export function isArrangement(text: string): boolean {
  try {
    parseArrangement(text);
    return true;
  } catch {
    return false;
  }
}

function serializeTrack(track: ArrangementTrack): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: track.id,
    name: track.name,
    file: track.file,
  };
  if (track.type !== undefined && track.type !== "audio") {
    out.type = track.type;
  }
  if (track.offset !== undefined && track.offset !== 0) {
    out.offset = Number(track.offset.toFixed(6));
  }
  if (track.gain !== undefined && track.gain !== 1) {
    out.gain = Number(track.gain.toFixed(4));
  }
  if (track.pan !== undefined && track.pan !== 0) {
    out.pan = Number(track.pan.toFixed(4));
  }
  if (track.clips && track.clips.length > 0) {
    out.clips = track.clips.map((clip) => ({
      id: clip.id,
      start: Number(clip.start.toFixed(6)),
      trimStart: Number(clip.trimStart.toFixed(6)),
      duration: Number(clip.duration.toFixed(6)),
    }));
  }
  return out;
}

function serializeMarkers(
  markers: ArrangementMarker[],
): Array<{ time: number; position: { section: number } }> {
  return [...markers]
    .sort((a, b) => a.time - b.time)
    .map((marker) => ({
      time: Number(marker.time.toFixed(3)),
      position: { section: marker.position.section },
    }));
}

export function updateArrangement(
  text: string,
  updates: {
    title?: string;
    extends?: string;
    leadsheet?: InlineLeadsheet;
    key?: string;
    capo?: number;
    tracks?: ArrangementTrack[];
    markers?: ArrangementMarker[];
  },
): string {
  const result = edit(text, (doc) => {
    if ("title" in updates) {
      if (updates.title === undefined) doc.delete("title");
      else doc.set("title", updates.title);
    }
    if ("extends" in updates) {
      if (updates.extends === undefined) doc.delete("extends");
      else doc.set("extends", updates.extends);
    }
    if ("leadsheet" in updates) {
      if (updates.leadsheet === undefined) doc.delete("leadsheet");
      else doc.set("leadsheet", doc.createNode(updates.leadsheet));
    }
    if ("key" in updates) {
      if (updates.key === undefined) doc.delete("key");
      else doc.set("key", updates.key);
    }
    if ("capo" in updates) {
      if (updates.capo === undefined) doc.delete("capo");
      else doc.set("capo", updates.capo);
    }
    if ("tracks" in updates) {
      if (!updates.tracks || updates.tracks.length === 0) {
        doc.delete("tracks");
      } else {
        doc.set(
          "tracks",
          doc.createNode(updates.tracks.map((t) => serializeTrack(t))),
        );
      }
    }
    if ("markers" in updates) {
      if (!updates.markers || updates.markers.length === 0) {
        doc.delete("markers");
      } else {
        doc.set("markers", doc.createNode(serializeMarkers(updates.markers)));
      }
    }
  });
  parseArrangement(result);
  return result;
}

export function createArrangement(
  arrangement: Omit<Arrangement, "format">,
): string {
  return updateArrangement("format: musicociel/1\n", arrangement);
}

export function defaultArrangementPathForSong(songPath: string): string {
  const slash = songPath.lastIndexOf("/");
  const dir = slash >= 0 ? songPath.slice(0, slash + 1) : "";
  const name = slash >= 0 ? songPath.slice(slash + 1) : songPath;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `${dir}${stem}.musicociel`;
}

export function defaultAudioPathForTrack(
  songPath: string,
  trackId: string,
  extension: string,
): string {
  const cleanExt = extension.replace(/^\.+/, "").toLowerCase() || "opus";
  const safeId = trackId.replace(/[^a-zA-Z0-9_-]+/g, "-") || "track";
  const slash = songPath.lastIndexOf("/");
  const dir = slash >= 0 ? songPath.slice(0, slash) : "";
  const name = slash >= 0 ? songPath.slice(slash + 1) : songPath;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const folderName = dir.split("/").at(-1);
  if (dir && folderName && folderName.toLowerCase() === stem.toLowerCase()) {
    return `${dir}/audio/${safeId}.${cleanExt}`;
  }
  const slug =
    stem
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "song";
  return dir
    ? `${dir}/audio/${slug}-${safeId}.${cleanExt}`
    : `audio/${slug}-${safeId}.${cleanExt}`;
}

export function isInlineLeadsheet(value: unknown): value is InlineLeadsheet {
  return (
    isRecord(value) &&
    (value.type === "chordpro" || value.type === "opensong") &&
    typeof value.content === "string"
  );
}

function assertValidLibraryId(library: string): void {
  if (
    !library ||
    library === "." ||
    library === ".." ||
    library.includes("/") ||
    library.includes("\\") ||
    library.includes("\0")
  ) {
    throw new Error("Invalid library reference");
  }
}

export function parseLibraryReference(
  ref: string,
): { library: string; path: string } | undefined {
  if (!ref.startsWith("lib://")) return undefined;
  const rest = ref.slice("lib://".length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) {
    throw new Error("Invalid lib:// reference");
  }
  const library = rest.slice(0, slash);
  const rawPath = rest.slice(slash + 1);
  assertValidLibraryId(library);
  const path = resolveReference("", rawPath);
  return { library, path };
}

export function formatLibraryReference(library: string, path: string): string {
  assertValidLibraryId(library);
  const normalized = resolveReference("", path);
  return `lib://${library}/${normalized}`;
}

export function resolveSetlistReference(
  fromLibrary: string,
  fromPath: string,
  ref: string,
): { library: string; path: string } {
  const parsed = parseLibraryReference(ref);
  if (parsed) return parsed;
  return {
    library: fromLibrary,
    path: resolveReference(fromPath, ref),
  };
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
    if (!isRecord(entry) || typeof entry.id !== "string")
      throw new Error("Invalid setlist entry");
    if (entry.extends === undefined && entry.leadsheet === undefined)
      throw new Error("Setlist entry must have extends or leadsheet");
    if (ids.has(entry.id))
      throw new Error(`Duplicate setlist entry id: ${entry.id}`);
    ids.add(entry.id);
    if (entry.extends !== undefined) {
      if (typeof entry.extends !== "string")
        throw new Error("Invalid setlist entry");
      if (entry.extends.startsWith("lib://")) {
        parseLibraryReference(entry.extends);
      } else if (
        entry.extends.includes("\0") ||
        entry.extends.startsWith("/") ||
        /^[a-zA-Z]:(?:$|\/)/.test(entry.extends) ||
        /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(entry.extends) ||
        entry.extends
          .split("/")
          .some((segment) => segment.toLowerCase() === ".git") ||
        entry.extends.includes("\\")
      ) {
        throw new Error("Setlist references must be relative paths or lib://");
      }
    }
    if (entry.leadsheet !== undefined && !isInlineLeadsheet(entry.leadsheet))
      throw new Error("Invalid inline setlist leadsheet");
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
      else item.set(key, isRecord(value) ? doc.createNode(value) : value);
    }
  });
}

export function updateSetlistTitle(text: string, title: string): string {
  const result = edit(text, (doc) => {
    doc.set("title", title);
  });
  parseSetlist(result);
  return result;
}

export function createSetlist(setlist: {
  title: string;
  date?: string;
  entries?: Array<Omit<SetlistEntry, "id"> & { id?: string }>;
}): string {
  let result = edit("format: musicociel/1\ntype: setlist\n", (doc) => {
    doc.set("title", setlist.title);
    if (setlist.date) doc.set("date", setlist.date);
    doc.set("entries", doc.createNode([]));
  });
  for (const entry of setlist.entries ?? []) {
    result = addEntry(result, entry);
  }
  parseSetlist(result);
  return result;
}

export function resolveReference(fromPath: string, ref: string): string {
  if (ref.startsWith("lib://"))
    throw new Error("Use resolveSetlistReference for lib:// references");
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

export function relativeReference(
  fromFilePath: string,
  toFilePath: string,
): string {
  assertRelativeRepoPath(fromFilePath, "Source path");
  assertRelativeRepoPath(toFilePath, "Target path");
  const fromDir = fromFilePath.split("/").slice(0, -1).filter(Boolean);
  const toParts = toFilePath.split("/").filter(Boolean);
  let common = 0;
  while (
    common < fromDir.length &&
    common < toParts.length - 1 &&
    fromDir[common] === toParts[common]
  ) {
    common += 1;
  }
  const ups = Array.from({ length: fromDir.length - common }, () => "..");
  return [...ups, ...toParts.slice(common)].join("/");
}
