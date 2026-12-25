export interface SessionPlanEntry {
  id: string;
  library: string;
  path: string;
  commit: string;
  title?: string;
  artist?: string;
  key?: string;
  capo?: number;
  comment?: string;
}

export interface SessionState {
  entry?: string;
  slide?: { entry: string; section: number };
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
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as SessionPlanEntry).id !== "string" ||
      typeof (entry as SessionPlanEntry).library !== "string" ||
      typeof (entry as SessionPlanEntry).path !== "string" ||
      typeof (entry as SessionPlanEntry).commit !== "string" ||
      !isGitObjectId((entry as SessionPlanEntry).commit)
    )
      return false;
    const capo = (entry as SessionPlanEntry).capo;
    if (
      capo !== undefined &&
      (typeof capo !== "number" ||
        !Number.isInteger(capo) ||
        capo < -11 ||
        capo > 11)
    )
      return false;
    const id = (entry as SessionPlanEntry).id;
    if (ids.has(id)) return false;
    ids.add(id);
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
    state.slide.section >= 0
  );
}
