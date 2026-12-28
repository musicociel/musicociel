import { describe, expect, it } from "vitest";
import {
  createLocalSession,
  endLocalSession,
  getLocalSession,
  isLocalSessionId,
  listLocalSessions,
  saveLocalSession,
  songTextKey,
} from "../src/client/lib/local-sessions.js";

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
