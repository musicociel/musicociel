import { afterEach, describe, expect, it } from "vitest";
import {
  addToCurrentSession,
  clearCurrentSession,
  getCurrentSession,
  loadCurrentSessionPlan,
  LOCAL_SESSION_ROLES,
  makeCurrentInSession,
  setCurrentSession,
  validateCurrentSession,
} from "../src/client/lib/current-session.js";
import {
  createLocalSession,
  endLocalSession,
  getLocalSession,
  isLocalSessionId,
  listLocalSessions,
  saveLocalSession,
  songTextKey,
} from "../src/client/lib/local-sessions.js";

const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("local-sessions", () => {
  it("persists local sessions until explicitly ended", () => {
    const storage = memoryStorage();
    const created = createLocalSession(
      {
        title: "Sunday Local",
        plan: [
          {
            id: "e1",
            library: "local:library",
            path: "grace.cho",
            commit: "local",
            title: "Amazing Grace",
          },
        ],
        state: { entry: "e1", slide: { entry: "e1", section: 0 } },
        songTexts: {
          [songTextKey("local:library", "grace.cho")]:
            "{title: Amazing Grace}\n\n[G]Amazing grace\n",
        },
      },
      storage,
    );

    expect(isLocalSessionId(created.id)).toBe(true);
    expect(created.id.slice("local:".length)).toMatch(uuidV4);
    expect(isLocalSessionId("abc123")).toBe(false);
    expect(listLocalSessions(storage)).toHaveLength(1);
    expect(getLocalSession(created.id, storage)?.title).toBe("Sunday Local");

    saveLocalSession(
      {
        ...created,
        state: { entry: "e1", slide: { entry: "e1", section: 1 } },
      },
      storage,
    );
    expect(getLocalSession(created.id, storage)?.state.slide?.section).toBe(1);

    endLocalSession(created.id, storage);
    expect(getLocalSession(created.id, storage)).toBeUndefined();
    expect(listLocalSessions(storage)).toHaveLength(0);
  });
});

describe("current-session local parity", () => {
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    clearCurrentSession();
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("validates, loads plan, adds songs, and switches live entry for local sessions", async () => {
    const storage = memoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });

    const created = createLocalSession({ title: "Local Rehearsal" }, storage);
    setCurrentSession({
      room: created.id,
      name: "Stale Name",
      roles: ["host"],
    });

    await validateCurrentSession();
    expect(getCurrentSession()).toEqual({
      room: created.id,
      name: "Local Rehearsal",
      roles: [...LOCAL_SESSION_ROLES],
    });

    await addToCurrentSession(
      { library: "local:library", path: "a.cho", commit: "local" },
      false,
    );
    const planAfterAdd = await loadCurrentSessionPlan();
    expect(planAfterAdd?.plan).toHaveLength(1);
    expect(planAfterAdd?.liveEntryId).toBeUndefined();

    const firstId = planAfterAdd!.plan[0]!.id;
    expect(firstId).toMatch(uuidV4);
    await makeCurrentInSession(firstId);
    const planAfterCurrent = await loadCurrentSessionPlan();
    expect(planAfterCurrent?.liveEntryId).toBe(firstId);

    endLocalSession(created.id, storage);
    await validateCurrentSession();
    expect(getCurrentSession()).toBeNull();
  });
});
