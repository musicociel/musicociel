import { metadata } from "@musicociel/chordpro";
import {
  isInlinePlanEntry,
  isLibraryPlanEntry,
  isSessionState,
  type SessionPlanEntry,
  type SessionState,
} from "../../protocol/index.js";
import type { ClientPublicationStore } from "./storage.js";
import { parseSong, songTitleFromPath } from "../../core/index.js";

export interface SessionSnapshot {
  plan: SessionPlanEntry[];
  state: SessionState | null;
}

export const sessionSnapshotUpdatedEvent =
  "musicociel:session-snapshot-updated";

export function sessionSnapshotStorageKey(room: string): string {
  return `musicociel.session.${room}`;
}

export function sessionSnapshotPlanChanged(
  previous: SessionSnapshot,
  next: SessionSnapshot,
): boolean {
  return (
    JSON.stringify(previous.plan) !== JSON.stringify(next.plan) ||
    previous.state?.entry !== next.state?.entry
  );
}

export interface SessionSongActions {
  inPlan: boolean;
  addToPlan: boolean;
  addAndMakeCurrent: boolean;
  makeCurrent: boolean;
  makeCurrentEntryId?: string;
}

export function appendPlanEntryOnce(
  plan: SessionPlanEntry[],
  entry: SessionPlanEntry,
): SessionPlanEntry[] | undefined {
  if (plan.some((item) => item.id === entry.id)) return undefined;
  return [...plan, entry];
}

export interface PendingSessionPlanEdit {
  baseVersion: number;
  entries: SessionPlanEntry[];
}

export function isEditableKeyboardTarget(
  target: { tagName?: string; isContentEditable?: boolean } | null,
): boolean {
  const tagName = target?.tagName?.toLowerCase();
  return (
    target?.isContentEditable === true ||
    tagName === "input" ||
    tagName === "select" ||
    tagName === "textarea"
  );
}

export function isInteractiveKeyboardTarget(
  target: {
    tagName?: string;
    isContentEditable?: boolean;
    role?: string | null;
  } | null,
): boolean {
  const tagName = target?.tagName?.toLowerCase();
  return (
    isEditableKeyboardTarget(target) ||
    tagName === "button" ||
    tagName === "a" ||
    tagName === "summary" ||
    target?.role === "button"
  );
}

export function hasOpenKeyboardOverlay(): boolean {
  return (
    typeof document !== "undefined" &&
    Boolean(
      document.querySelector(
        '[role="dialog"],dialog[open],[popover]:popover-open',
      ),
    )
  );
}

export function hasKeyboardModifiers(
  event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey">,
): boolean {
  return event.altKey || event.ctrlKey || event.metaKey;
}

export function pageDirectionFromKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "shiftKey">,
  includeVerticalArrows = false,
): -1 | 1 | undefined {
  switch (event.key) {
    case "ArrowLeft":
    case "PageUp":
      return -1;
    case "ArrowRight":
    case "PageDown":
      return 1;
    case "ArrowUp":
      return includeVerticalArrows ? -1 : undefined;
    case "ArrowDown":
      return includeVerticalArrows ? 1 : undefined;
    case " ":
    case "Spacebar":
      return event.shiftKey ? -1 : 1;
    default:
      return undefined;
  }
}

export function shouldIgnoreSessionShortcut(
  target: {
    tagName?: string;
    isContentEditable?: boolean;
    role?: string | null;
    closest?: (selector: string) => unknown;
  } | null,
  key: string,
): boolean {
  return (
    Boolean(
      target?.closest?.('[role="dialog"],[role="menu"],[role="listbox"]'),
    ) ||
    isEditableKeyboardTarget(target) ||
    (isInteractiveKeyboardTarget(target) &&
      ["Enter", " ", "Spacebar"].includes(key))
  );
}

export function viewedEntryAfterLiveChange(
  viewedEntryId: string,
  following: boolean,
  nextLiveEntryId: string | undefined,
  plan: Pick<SessionPlanEntry, "id">[],
): string {
  const hasEntry = (id: string | undefined) =>
    id !== undefined && plan.some((entry) => entry.id === id);
  const fallback = hasEntry(nextLiveEntryId)
    ? nextLiveEntryId!
    : (plan[0]?.id ?? "");
  if (!hasEntry(viewedEntryId) || following) return fallback;
  return viewedEntryId;
}

export function sessionSongActions(
  plan: Pick<SessionPlanEntry, "id" | "library" | "path">[],
  liveEntryId: string | undefined,
  song: { library: string; path: string },
  rights: readonly string[],
): SessionSongActions {
  const matching = plan
    .map((entry, index) => ({ entry, index }))
    .filter(
      ({ entry }) => entry.library === song.library && entry.path === song.path,
    );
  const liveIndex = plan.findIndex((entry) => entry.id === liveEntryId);
  const target = matching.find(({ index }) => index > liveIndex) ?? matching[0];
  const inPlan = matching.length > 0;
  const canEditPlan = rights.includes("host") || rights.includes("editPlan");
  const canSetSong =
    rights.includes("operator") ||
    rights.includes("host") ||
    rights.includes("setSong");
  const addToPlan = canEditPlan;
  const addAndMakeCurrent = !inPlan && addToPlan && canSetSong;
  const makeCurrent = inPlan && canSetSong;

  return {
    inPlan,
    addToPlan,
    addAndMakeCurrent,
    makeCurrent,
    ...(makeCurrent && target ? { makeCurrentEntryId: target.entry.id } : {}),
  };
}

export function sessionPlanRowActions(
  entry: Pick<SessionPlanEntry, "id">,
  liveEntryId: string | undefined,
  rights: readonly string[],
): SessionSongActions {
  const makeCurrent =
    entry.id !== liveEntryId &&
    (rights.includes("operator") ||
      rights.includes("host") ||
      rights.includes("setSong"));
  return {
    inPlan: true,
    addToPlan: false,
    addAndMakeCurrent: false,
    makeCurrent,
    ...(makeCurrent ? { makeCurrentEntryId: entry.id } : {}),
  };
}

export function sessionPlanContentKey(
  plan: Pick<SessionPlanEntry, "library" | "path" | "commit" | "leadsheet">[],
): string {
  return JSON.stringify(
    [
      ...new Set(
        plan
          .filter((entry) => !entry.leadsheet)
          .map(({ library, path, commit }) =>
            JSON.stringify([library ?? "", path ?? "", commit ?? ""]),
          ),
      ),
    ].sort(),
  );
}

export function completedSessionPlanPreloadKey(
  key: string,
  missing: readonly string[],
): string | undefined {
  return missing.length ? undefined : key;
}

export function sessionSlideSection(
  state: SessionState | null,
  viewedEntryId: string,
): number {
  return state?.entry === viewedEntryId && state.slide?.entry === state.entry
    ? state.slide.section
    : 0;
}

export function sessionSlideSourcePosition(
  state: SessionState | null,
  viewedEntryId: string,
): number | undefined {
  return state?.entry === viewedEntryId && state.slide?.entry === state.entry
    ? state.slide.sourcePosition
    : undefined;
}

export function clampSlideSection(
  section: number,
  sectionCount: number,
): number {
  if (sectionCount <= 0) return 0;
  const maximum = Math.max(0, Math.trunc(sectionCount) - 1);
  return Math.min(maximum, Math.max(0, Math.trunc(section)));
}

export function nextSessionEntryId(
  plan: Pick<SessionPlanEntry, "id">[],
  currentId: string,
  offset: number,
): string | undefined {
  const index = plan.findIndex((entry) => entry.id === currentId);
  const nextIndex = index + offset;
  if (
    index < 0 ||
    !Number.isInteger(offset) ||
    nextIndex < 0 ||
    nextIndex >= plan.length
  )
    return undefined;
  return plan[nextIndex]?.id;
}

export function sessionSongContent<T>(
  hasActiveEntry: boolean,
  song: T | undefined,
  text: string,
): { song: T | undefined; text: string } {
  return hasActiveEntry && song
    ? { song, text }
    : { song: undefined, text: "" };
}

export interface PreloadResult {
  completed: number;
  total: number;
  missing: string[];
}

export interface SessionEntryViewSettings {
  capo: number;
  transpose: number;
}

export function sessionEntryViewSettingsKey(
  entryId: string,
  sourceKey: string,
  entryCapo: number | undefined,
): string {
  return JSON.stringify([entryId, sourceKey, entryCapo]);
}

export function sessionEntryViewSettings(
  settings: Map<string, Partial<SessionEntryViewSettings>>,
  entryId: string,
  defaults: SessionEntryViewSettings,
): SessionEntryViewSettings {
  const stored = settings.get(entryId);
  return {
    capo: stored?.capo ?? defaults.capo,
    transpose: stored?.transpose ?? defaults.transpose,
  };
}

export function rememberSessionEntryViewSettings(
  settings: Map<string, Partial<SessionEntryViewSettings>>,
  entryId: string,
  value: Partial<SessionEntryViewSettings>,
): void {
  settings.set(entryId, { ...settings.get(entryId), ...value });
}

export function clearSessionEntryViewSetting(
  settings: Map<string, Partial<SessionEntryViewSettings>>,
  entryId: string,
  key: keyof SessionEntryViewSettings,
): void {
  const stored = settings.get(entryId);
  if (!stored) return;
  const remaining = { ...stored };
  delete remaining[key];
  if (Object.keys(remaining).length) settings.set(entryId, remaining);
  else settings.delete(entryId);
}

function stateForPlan(
  value: unknown,
  plan: SessionPlanEntry[],
): SessionState | null {
  if (!isSessionState(value)) return null;
  if (value.entry && !plan.some((entry) => entry.id === value.entry)) {
    return value.maxSlideLines === undefined
      ? null
      : { maxSlideLines: value.maxSlideLines };
  }
  if (value.slide && !plan.some((entry) => entry.id === value.slide?.entry)) {
    const state = { ...value };
    delete state.slide;
    return state;
  }
  return value;
}

export function sessionPlanEntryFromSource(
  base: { id: string; library: string; path: string; commit: string },
  source: string,
  overrides: Partial<
    Pick<SessionPlanEntry, "title" | "artist" | "key" | "capo" | "comment">
  > = {},
): SessionPlanEntry {
  let songMetadata: ReturnType<typeof metadata> = {};
  try {
    songMetadata = metadata(parseSong(base.path, source));
  } catch {
    songMetadata = {};
  }
  const overrideTitle = overrides.title?.trim();
  const fileName = base.path.split("/").at(-1);
  const title =
    (overrideTitle && overrideTitle !== fileName ? overrideTitle : undefined) ||
    songMetadata.title ||
    songTitleFromPath(base.path) ||
    overrideTitle;
  const artist = overrides.artist?.trim() || songMetadata.artist;
  const key = overrides.key?.trim();
  return {
    ...base,
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
    ...(key ? { key } : {}),
    ...(overrides.capo !== undefined ? { capo: overrides.capo } : {}),
    ...(overrides.comment ? { comment: overrides.comment } : {}),
  };
}

export async function sessionPlanEntryFromCurrentHead(
  base: { id: string; library: string; path: string },
  getCurrentHead: (library: string) => Promise<string>,
  loadSource: (
    library: string,
    path: string,
    commit: string,
  ) => Promise<string>,
): Promise<SessionPlanEntry> {
  const commit = await getCurrentHead(base.library);
  const source = await loadSource(base.library, base.path, commit);
  return sessionPlanEntryFromSource({ ...base, commit }, source);
}

export function sessionSongKey(
  entry: Pick<SessionPlanEntry, "key"> | undefined,
  currentSongKey?: string,
): string | undefined {
  return entry?.key ?? currentSongKey;
}

export function mergePlanKeyCapoDraft(
  current: SessionPlanEntry,
  opened: { key: string; capo: number | undefined },
  draft: { key: string; capo: number | undefined },
): SessionPlanEntry {
  const merged = { ...current };
  if (draft.key !== opened.key) {
    if (draft.key) merged.key = draft.key;
    else delete merged.key;
  }
  if (draft.capo !== opened.capo) {
    if (draft.capo === undefined) delete merged.capo;
    else merged.capo = draft.capo;
  }
  return merged;
}

export function isEndedJoinError(
  message: { type?: unknown; code?: unknown },
  joining: boolean,
): boolean {
  return (
    joining &&
    message.type === "error" &&
    (message.code === "not_found" || message.code === "ended")
  );
}

export function isRevokedJoinError(
  message: { type?: unknown; code?: unknown },
  joining: boolean,
): boolean {
  return (
    message.type === "access_revoked" ||
    message.type === "accessRevoked" ||
    (message.type === "error" &&
      (message.code === "access_revoked" ||
        message.code === "access_denied" ||
        (joining && message.code === "forbidden")))
  );
}

export function sessionEntryTitle(
  entry: Pick<SessionPlanEntry, "path" | "title">,
): string {
  return entry.title ?? entry.path?.split("/").at(-1) ?? entry.path ?? "";
}

export function applySessionMessage(
  current: SessionSnapshot,
  message: Record<string, unknown>,
): SessionSnapshot {
  if (message.type === "joined") {
    const plan = Array.isArray(message.plan)
      ? (message.plan as SessionPlanEntry[])
      : current.plan;
    return {
      plan,
      state: stateForPlan(message.state, plan),
    };
  }
  if (message.type === "plan" && Array.isArray(message.plan)) {
    const plan = message.plan as SessionPlanEntry[];
    return {
      ...current,
      plan,
      state: stateForPlan(current.state, plan),
    };
  }
  if (message.type === "ended") return { plan: [], state: null };
  if (message.type === "state")
    return {
      ...current,
      state: stateForPlan(message.state, current.plan),
    };
  return current;
}

export function pendingPlanEntriesAfterAcknowledgement(
  serverPlan: SessionPlanEntry[],
  sentEntries: SessionPlanEntry[],
  pendingEntries: SessionPlanEntry[],
): SessionPlanEntry[] | undefined {
  if (
    JSON.stringify(serverPlan) !== JSON.stringify(sentEntries) ||
    JSON.stringify(pendingEntries) === JSON.stringify(sentEntries)
  )
    return undefined;
  return pendingEntries;
}

export function confirmedPlanEntryId(
  entryId: string | undefined,
  acknowledgedPlan: SessionPlanEntry[],
): string | undefined {
  return entryId && acknowledgedPlan.some((entry) => entry.id === entryId)
    ? entryId
    : undefined;
}

export function saveSessionSnapshot(room: string, snapshot: SessionSnapshot) {
  if (typeof localStorage === "undefined") return;
  const previous = loadSessionSnapshot(room);
  localStorage.setItem(
    sessionSnapshotStorageKey(room),
    JSON.stringify(snapshot),
  );
  if (
    typeof window !== "undefined" &&
    sessionSnapshotPlanChanged(previous, snapshot)
  )
    window.dispatchEvent(
      new CustomEvent(sessionSnapshotUpdatedEvent, { detail: { room } }),
    );
}

export function savePendingPlanEdit(
  room: string,
  edit: PendingSessionPlanEdit,
  storage?: Pick<Storage, "setItem">,
): void {
  const target =
    storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  target?.setItem(`musicociel.pendingPlan.${room}`, JSON.stringify(edit));
}

export function loadPendingPlanEdit(
  room: string,
  storage?: Pick<Storage, "getItem">,
): PendingSessionPlanEdit | undefined {
  const target =
    storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  if (!target) return undefined;
  try {
    const value: unknown = JSON.parse(
      target.getItem(`musicociel.pendingPlan.${room}`) ?? "null",
    );
    if (!value || typeof value !== "object") return undefined;
    const edit = value as { baseVersion?: unknown; entries?: unknown };
    if (
      !Number.isSafeInteger(edit.baseVersion) ||
      (edit.baseVersion as number) < 0 ||
      !Array.isArray(edit.entries)
    )
      return undefined;
    return {
      baseVersion: edit.baseVersion as number,
      entries: edit.entries as SessionPlanEntry[],
    };
  } catch {
    return undefined;
  }
}

export function clearPendingPlanEdit(
  room: string,
  storage?: Pick<Storage, "removeItem">,
): void {
  const target =
    storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  target?.removeItem(`musicociel.pendingPlan.${room}`);
}

export function clearSessionSnapshot(
  room: string,
  storage: Pick<Storage, "removeItem">,
): void {
  storage.removeItem(sessionSnapshotStorageKey(room));
  storage.removeItem(`musicociel.sessionVersion.${room}`);
  storage.removeItem(`musicociel.viewed.${room}`);
  clearPendingPlanEdit(room, storage);
}

export function loadSessionSnapshot(room: string): SessionSnapshot {
  try {
    if (typeof localStorage === "undefined") return { plan: [], state: null };
    const value = JSON.parse(
      localStorage.getItem(sessionSnapshotStorageKey(room)) ?? "null",
    ) as Partial<SessionSnapshot> | null;
    return {
      plan: Array.isArray(value?.plan) ? value.plan : [],
      state: Array.isArray(value?.plan)
        ? stateForPlan(value.state, value.plan)
        : null,
    };
  } catch {
    return { plan: [], state: null };
  }
}

export async function preloadSessionPlan(
  plan: SessionPlanEntry[],
  storeFor: (library: string) => ClientPublicationStore,
  fetcher: typeof fetch = fetch,
  onProgress: (completed: number, total: number) => void = () => undefined,
): Promise<PreloadResult> {
  let completed = 0;
  const missing: string[] = [];
  for (const entry of plan) {
    if (isInlinePlanEntry(entry) || !isLibraryPlanEntry(entry)) {
      completed++;
      onProgress(completed + missing.length, plan.length);
      continue;
    }
    try {
      const store = storeFor(entry.library);
      if (!(await store.getSnapshot(entry.commit, entry.path))) {
        const path = entry.path.split("/").map(encodeURIComponent).join("/");
        const response = await fetcher(
          `/api/libraries/${encodeURIComponent(entry.library)}/at/${entry.commit}/${path}`,
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        try {
          await store.putSnapshot(entry.commit, entry.path, bytes);
        } catch (cause) {
          console.warn("Could not cache preloaded session song", cause);
        }
      }
      completed++;
    } catch {
      missing.push(`${entry.library}/${entry.path}`);
    }
    onProgress(completed + missing.length, plan.length);
  }
  return { completed, total: plan.length, missing };
}
