import {
  formatLibraryReference,
  type InlineLeadsheet,
  type InlineLeadsheetType,
  type SetlistEntry,
} from "@musicociel/format";
import { metadata } from "@musicociel/chordpro";
import { parseSong, songFormat } from "../../core/index.js";
import type { SessionPlanEntry } from "../../protocol/index.js";
import { getLibraries } from "./api.js";
import { isMusicocielPath, loadLibrarySong } from "./arrangement.js";
import {
  clearCurrentSession,
  currentSessionStore,
  getCurrentSession,
  showCurrentSessionToast,
  type CurrentSessionRecord,
} from "./current-session.js";
import { LOCAL_SONG_COMMIT } from "./local-sessions.js";
import * as m from "./paraglide/messages.js";
import { sessionPlanEntryFromSource } from "./session-state.js";
import { appendSong, referenceForSong } from "./setlist.js";

function isLocalLibraryId(id: string | undefined): boolean {
  if (!id) return false;
  return (
    id === "local:library" ||
    id === "local:files" ||
    id.startsWith("local:folder:")
  );
}

const listStorageKey = "musicociel.currentList";
const draftKeyPrefix = "musicociel.setlistDraft.";
export const setlistDraftUpdatedEvent = "musicociel:setlist-draft-updated";

export interface CurrentSetlistRecord {
  kind: "setlist";
  library: string;
  path: string;
  name: string;
  canEdit: boolean;
  owner?: string;
}

export interface CurrentSessionListRecord extends CurrentSessionRecord {
  kind: "session";
}

export type CurrentListRecord = CurrentSessionListRecord | CurrentSetlistRecord;

export interface SetlistDraftRecord {
  library: string;
  path: string;
  owner?: string;
  draftSource: string;
  baseSource?: string;
  updatedAt: number;
}

export interface SongCandidate {
  library: string;
  path: string;
  title?: string;
  artist?: string;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storageTarget(storage?: StorageLike): StorageLike | undefined {
  return (
    storage ?? (typeof localStorage === "undefined" ? undefined : localStorage)
  );
}

function parseListRecord(value: string | null): CurrentListRecord | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Record<string, unknown>;
    if (candidate.kind === "session") {
      if (
        typeof candidate.room === "string" &&
        typeof candidate.name === "string" &&
        Array.isArray(candidate.rights) &&
        candidate.rights.every((r) => typeof r === "string")
      ) {
        return {
          kind: "session",
          room: candidate.room,
          name: candidate.name,
          rights: candidate.rights as string[],
        };
      }
      return null;
    }
    if (candidate.kind === "setlist") {
      if (
        typeof candidate.library === "string" &&
        typeof candidate.path === "string" &&
        typeof candidate.name === "string" &&
        typeof candidate.canEdit === "boolean"
      ) {
        return {
          kind: "setlist",
          library: candidate.library,
          path: candidate.path,
          name: candidate.name,
          canEdit: candidate.canEdit,
          ...(typeof candidate.owner === "string"
            ? { owner: candidate.owner }
            : {}),
        };
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

function readStoredList(storage?: StorageLike): CurrentListRecord | null {
  try {
    const stored = parseListRecord(
      storageTarget(storage)?.getItem(listStorageKey) ?? null,
    );
    if (stored) return stored;
    const session = getCurrentSession();
    if (session) return { kind: "session", ...session };
    return null;
  } catch {
    return null;
  }
}

let currentListValue: CurrentListRecord | null = readStoredList();
const listSubscribers = new Set<(value: CurrentListRecord | null) => void>();

function publishList(value: CurrentListRecord | null): void {
  currentListValue = value;
  for (const subscriber of listSubscribers) subscriber(value);
}

function writeList(
  value: CurrentListRecord | null,
  storage?: StorageLike,
): void {
  try {
    const target = storageTarget(storage);
    if (value) target?.setItem(listStorageKey, JSON.stringify(value));
    else target?.removeItem(listStorageKey);
  } catch {
    // Ignore storage quota or private-mode errors
  }
  publishList(value);
}

// Keep currentListStore synchronized whenever currentSessionStore updates.
let ignoreSessionSync = false;
currentSessionStore.subscribe((session) => {
  if (ignoreSessionSync) return;
  if (session) {
    writeList({ kind: "session", ...session });
  } else if (currentListValue?.kind === "session") {
    writeList(null);
  }
});

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === listStorageKey) {
      publishList(parseListRecord(event.newValue));
    }
  });
}

export const currentListStore = {
  subscribe(subscriber: (value: CurrentListRecord | null) => void) {
    listSubscribers.add(subscriber);
    subscriber(currentListValue);
    return () => {
      listSubscribers.delete(subscriber);
    };
  },
};

export function getCurrentList(): CurrentListRecord | null {
  return currentListValue;
}

export function setCurrentSetlist(
  record: Omit<CurrentSetlistRecord, "kind">,
  storage?: StorageLike,
): void {
  // Opening a setlist replaces any active session in the unified current-list store.
  ignoreSessionSync = true;
  try {
    clearCurrentSession(undefined, storage);
  } finally {
    ignoreSessionSync = false;
  }
  writeList({ kind: "setlist", ...record }, storage);
}

export function clearCurrentSetlist(
  library?: string,
  path?: string,
  storage?: StorageLike,
): void {
  if (currentListValue?.kind !== "setlist") return;
  if (
    library !== undefined &&
    path !== undefined &&
    (currentListValue.library !== library || currentListValue.path !== path)
  ) {
    return;
  }
  writeList(null, storage);
}

export function clearCurrentList(storage?: StorageLike): void {
  ignoreSessionSync = true;
  try {
    clearCurrentSession(undefined, storage);
  } finally {
    ignoreSessionSync = false;
  }
  writeList(null, storage);
}

export function canEditCurrentList(list: CurrentListRecord | null): boolean {
  if (!list) return false;
  if (list.kind === "setlist") return list.canEdit;
  return (
    list.rights.includes("host") ||
    list.rights.includes("operator") ||
    list.rights.includes("editPlan")
  );
}

export function setlistHref(library: string, path: string): string {
  return `/lib/${encodeURIComponent(library)}/setlist/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

export function setlistDraftStorageKey(
  library: string,
  path: string,
  owner = "",
): string {
  return `${draftKeyPrefix}${owner}\0${library}\0${path}`;
}

export function getSetlistDraft(
  library: string,
  path: string,
  storage?: StorageLike,
  owner = "",
): SetlistDraftRecord | null {
  try {
    const raw =
      storageTarget(storage)?.getItem(
        setlistDraftStorageKey(library, path, owner),
      ) ?? null;
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as SetlistDraftRecord).draftSource !== "string"
    ) {
      return null;
    }
    return parsed as SetlistDraftRecord;
  } catch {
    return null;
  }
}

export function saveSetlistDraft(
  library: string,
  path: string,
  draftSource: string,
  baseSource?: string,
  storage?: StorageLike,
  owner = "",
): SetlistDraftRecord {
  const existing = getSetlistDraft(library, path, storage, owner);
  const record: SetlistDraftRecord = {
    library,
    path,
    ...(owner ? { owner } : {}),
    draftSource,
    baseSource: baseSource ?? existing?.baseSource,
    updatedAt: Date.now(),
  };
  try {
    storageTarget(storage)?.setItem(
      setlistDraftStorageKey(library, path, owner),
      JSON.stringify(record),
    );
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(setlistDraftUpdatedEvent, {
        detail: { library, path, owner },
      }),
    );
  }
  return record;
}

export function clearSetlistDraft(
  library: string,
  path: string,
  storage?: StorageLike,
  owner = "",
): void {
  try {
    storageTarget(storage)?.removeItem(
      setlistDraftStorageKey(library, path, owner),
    );
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(setlistDraftUpdatedEvent, {
        detail: { library, path, owner },
      }),
    );
  }
}

export function hasSetlistDraft(
  library: string,
  path: string,
  storage?: StorageLike,
  owner = "",
): boolean {
  return getSetlistDraft(library, path, storage, owner) !== null;
}

async function readSongText(library: string, path: string): Promise<string> {
  const { repositories } = await import("./repositories.js");
  await repositories.init();
  const backend = await repositories.get(library);
  if (!backend) throw new Error(`Library not found: ${library}`);
  return await backend.readText(path);
}

function inlineLeadsheetTypeFor(
  path: string,
  text: string,
): InlineLeadsheetType {
  return songFormat(path, text) === "opensong" ? "opensong" : "chordpro";
}

export async function buildSetlistEntryForSong(
  targetLibrary: string,
  targetSetlistPath: string,
  song: SongCandidate,
): Promise<{
  entry: Omit<SetlistEntry, "id"> & { id?: string };
  inlined: boolean;
}> {
  const title = song.title?.trim();
  if (song.library === targetLibrary) {
    return {
      entry: {
        extends: referenceForSong(targetSetlistPath, song.path),
        ...(title ? { title } : {}),
      },
      inlined: false,
    };
  }
  const songIsLocal = isLocalLibraryId(song.library);
  const targetIsLocal = isLocalLibraryId(targetLibrary);
  if (songIsLocal && !targetIsLocal) {
    let content = await readSongText(song.library, song.path);
    let contentPath = song.path;
    let type = inlineLeadsheetTypeFor(song.path, content);
    if (isMusicocielPath(song.path)) {
      // Inline the resolved song content, not the arrangement YAML.
      const loaded = await loadLibrarySong(song.library, song.path, {
        text: content,
      });
      content = loaded.text;
      contentPath = loaded.contentPath;
      type = loaded.format === "opensong" ? "opensong" : "chordpro";
    }
    let parsedTitle = title;
    if (!parsedTitle) {
      try {
        parsedTitle = metadata(parseSong(contentPath, content, type)).title;
      } catch {
        parsedTitle = undefined;
      }
    }
    return {
      entry: {
        leadsheet: { type, content },
        ...(parsedTitle ? { title: parsedTitle } : {}),
      },
      inlined: true,
    };
  }
  return {
    entry: {
      extends: formatLibraryReference(song.library, song.path),
      ...(title ? { title } : {}),
    },
    inlined: false,
  };
}

export async function buildInlineSessionEntry(
  id: string,
  song: SongCandidate,
  read: (library: string, path: string) => Promise<string> = readSongText,
): Promise<SessionPlanEntry> {
  let content: string;
  let contentPath = song.path;
  let type: InlineLeadsheetType;
  let arrangementTitle: string | undefined;
  if (isMusicocielPath(song.path)) {
    // Inline the resolved song content, not the arrangement YAML.
    const loaded = await loadLibrarySong(song.library, song.path, {
      readFile: read,
    });
    content = loaded.text;
    contentPath = loaded.contentPath;
    type = loaded.format === "opensong" ? "opensong" : "chordpro";
    arrangementTitle = loaded.title;
  } else {
    content = await read(song.library, song.path);
    type = inlineLeadsheetTypeFor(song.path, content);
  }
  let songMetadata: ReturnType<typeof metadata> = {};
  try {
    songMetadata = metadata(parseSong(contentPath, content, type));
  } catch {
    songMetadata = {};
  }
  const title = song.title?.trim() || arrangementTitle || songMetadata.title;
  const artist = song.artist?.trim() || songMetadata.artist;
  return {
    id,
    leadsheet: { type, content } as InlineLeadsheet,
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
  };
}

export async function buildSessionEntryForSong(
  id: string,
  isLocalSession: boolean,
  song: SongCandidate,
  options?: {
    getHead?: (library: string) => Promise<string>;
    loadSource?: (
      library: string,
      path: string,
      commit: string,
    ) => Promise<string>;
  },
): Promise<{ entry: SessionPlanEntry; inlined: boolean }> {
  const songIsLocal = isLocalLibraryId(song.library);
  if (songIsLocal && !isLocalSession) {
    return {
      entry: await buildInlineSessionEntry(id, song),
      inlined: true,
    };
  }
  if (songIsLocal) {
    const source = await readSongText(song.library, song.path);
    return {
      entry: sessionPlanEntryFromSource(
        {
          id,
          library: song.library,
          path: song.path,
          commit: LOCAL_SONG_COMMIT,
        },
        source,
        { title: song.title, artist: song.artist },
      ),
      inlined: false,
    };
  }
  const getHead =
    options?.getHead ??
    (async (library: string) => {
      const libs = await getLibraries();
      const head = libs.find((item) => item.name === library)?.head;
      if (!head) throw new Error(`Library not found: ${library}`);
      return head;
    });
  const loadSource =
    options?.loadSource ??
    (async (library: string, path: string) =>
      await readSongText(library, path));
  const commit = await getHead(song.library);
  const source = await loadSource(song.library, song.path, commit);
  return {
    entry: sessionPlanEntryFromSource(
      { id, library: song.library, path: song.path, commit },
      source,
      { title: song.title, artist: song.artist },
    ),
    inlined: false,
  };
}

export async function addToCurrentSetlist(
  song: SongCandidate,
  storage?: StorageLike,
): Promise<{ inlined: boolean; href: string }> {
  const current = getCurrentList();
  if (!current || current.kind !== "setlist") {
    throw new Error("No active setlist");
  }
  if (!current.canEdit) {
    throw new Error(m.forbidden());
  }
  const owner = current.owner ?? "";
  const existingDraft = getSetlistDraft(
    current.library,
    current.path,
    storage,
    owner,
  );
  let baseSource = existingDraft?.baseSource;
  let workingSource = existingDraft?.draftSource;
  if (workingSource === undefined) {
    workingSource = await readSongText(current.library, current.path);
    baseSource = workingSource;
  }
  const { entry, inlined } = await buildSetlistEntryForSong(
    current.library,
    current.path,
    song,
  );
  const nextSource = appendSong(workingSource, entry);
  saveSetlistDraft(
    current.library,
    current.path,
    nextSource,
    baseSource,
    storage,
    owner,
  );
  const href = setlistHref(current.library, current.path);
  showCurrentSessionToast({
    message: inlined ? m.localSongInlined() : m.addedToSetlist(),
    href,
    linkLabel: current.name,
  });
  return { inlined, href };
}
