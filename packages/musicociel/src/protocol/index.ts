export type InlineLeadsheetType = "chordpro" | "opensong" | "abc" | "nwctxt";

export interface InlineLeadsheet {
  type: InlineLeadsheetType;
  content: string;
}

function isInlineLeadsheet(value: unknown): value is InlineLeadsheet {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.type === "chordpro" ||
      candidate.type === "opensong" ||
      candidate.type === "abc" ||
      candidate.type === "nwctxt") &&
    typeof candidate.content === "string"
  );
}

export const MAX_INLINE_LEADSHEET_LENGTH = 512 * 1024;

export interface SessionPlanEntry {
  id: string;
  library?: string;
  path?: string;
  commit?: string;
  leadsheet?: InlineLeadsheet;
  title?: string;
  artist?: string;
  key?: string;
  capo?: number;
  comment?: string;
}

export function isInlinePlanEntry(
  entry: Pick<SessionPlanEntry, "leadsheet"> | undefined,
): entry is SessionPlanEntry & { leadsheet: InlineLeadsheet } {
  return Boolean(entry && isInlineLeadsheet(entry.leadsheet));
}

export function isLibraryPlanEntry(
  entry:
    | Pick<SessionPlanEntry, "library" | "path" | "commit" | "leadsheet">
    | undefined,
): entry is SessionPlanEntry & {
  library: string;
  path: string;
  commit: string;
} {
  return Boolean(
    entry &&
    !entry.leadsheet &&
    typeof entry.library === "string" &&
    entry.library.length > 0 &&
    typeof entry.path === "string" &&
    entry.path.length > 0 &&
    typeof entry.commit === "string" &&
    entry.commit.length > 0,
  );
}

export interface SessionState {
  entry?: string;
  slide?: { entry: string; section: number; sourcePosition?: number };
  maxSlideLines?: number;
}

export const DEFAULT_MAX_SLIDE_LINES = 5;

export function sessionMaxSlideLines(
  state: Pick<SessionState, "maxSlideLines"> | null | undefined,
): number {
  return state?.maxSlideLines ?? DEFAULT_MAX_SLIDE_LINES;
}

export function isGitObjectId(value: string): boolean {
  return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);
}

export function isSessionPlan(value: unknown): value is SessionPlanEntry[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  return value.every((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const candidate = entry as SessionPlanEntry;
    if (typeof candidate.id !== "string" || !candidate.id) return false;
    if (candidate.leadsheet !== undefined) {
      if (
        !isInlineLeadsheet(candidate.leadsheet) ||
        candidate.leadsheet.content.length > MAX_INLINE_LEADSHEET_LENGTH ||
        candidate.library !== undefined ||
        candidate.path !== undefined ||
        candidate.commit !== undefined
      )
        return false;
    } else if (
      typeof candidate.library !== "string" ||
      !candidate.library ||
      typeof candidate.path !== "string" ||
      !candidate.path ||
      typeof candidate.commit !== "string" ||
      !isGitObjectId(candidate.commit)
    ) {
      return false;
    }
    if (candidate.title !== undefined && typeof candidate.title !== "string")
      return false;
    if (candidate.artist !== undefined && typeof candidate.artist !== "string")
      return false;
    if (candidate.key !== undefined && typeof candidate.key !== "string")
      return false;
    if (
      candidate.comment !== undefined &&
      typeof candidate.comment !== "string"
    )
      return false;
    const capo = candidate.capo;
    if (
      capo !== undefined &&
      (typeof capo !== "number" ||
        !Number.isInteger(capo) ||
        capo < -11 ||
        capo > 11)
    )
      return false;
    if (ids.has(candidate.id)) return false;
    ids.add(candidate.id);
    return true;
  });
}

export function isSessionState(value: unknown): value is SessionState {
  if (!value || typeof value !== "object") return false;
  const state = value as SessionState;
  if (
    (Object.hasOwn(state, "entry") &&
      (typeof state.entry !== "string" || !state.entry)) ||
    Object.hasOwn(state, "position")
  )
    return false;
  if (
    state.maxSlideLines !== undefined &&
    (typeof state.maxSlideLines !== "number" ||
      !Number.isInteger(state.maxSlideLines) ||
      state.maxSlideLines < 0 ||
      state.maxSlideLines > 50)
  )
    return false;
  if (state.slide === undefined) return true;
  return (
    typeof state.slide === "object" &&
    state.slide !== null &&
    typeof state.slide.entry === "string" &&
    state.slide.entry.length > 0 &&
    Number.isInteger(state.slide.section) &&
    state.slide.section >= 0 &&
    (state.slide.sourcePosition === undefined ||
      (Number.isInteger(state.slide.sourcePosition) &&
        state.slide.sourcePosition >= 0))
  );
}
