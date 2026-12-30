import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { metadata, parse, sections } from "@musicociel/chordpro";
import type { SongSection } from "@musicociel/chordpro";
import { parse as parseYaml } from "@musicociel/plain-yaml";
import { parseSetlist, resolveReference } from "@musicociel/format";
import { MemoryPublicationStore, sha256 } from "@musicociel/publication/client";
import {
  browserFetch,
  checkServerReachability,
  commitFromWriteResponse,
  getCurrentLibraryHead,
  hasLibraryRight,
  libraryBaseUrl,
  libraryFileUrl,
  loadApiConfig,
  loadLibraries,
  loadUiConfig,
  putNewLibraryFile,
  readLibraryFileAtHead,
} from "../src/client/lib/api.js";
import { STATIC_UI_CONFIG } from "../src/protocol/ui-config.js";
import {
  ensureChordProExtension,
  isEditorSaveReady,
} from "../src/client/lib/song-editor.js";
import {
  isLoopbackHostname,
  preferredServerUrl,
  buildAccessLinkUrl,
  onlyLoopbackServerUrls,
  usableServerUrls,
} from "../src/client/lib/session-links.js";
import { toggleDirectRight } from "../src/client/lib/access-links.js";
import { rightLabel } from "../src/client/lib/rights-labels.js";
import { buildPagedListUrl } from "../src/client/lib/paged-list.svelte.js";
import {
  DEFAULT_OBS_OPTIONS,
  DEFAULT_PROJECTOR_SETTINGS,
  parseObsOptions,
  parseProjectorSettings,
} from "../src/client/lib/projector-options.js";
import { isImmersiveRoute } from "../src/client/lib/app-header.js";
import {
  cacheOnlineSongContent,
  resolveSongContent,
  SongNotFoundError,
} from "../src/client/lib/song-loading.js";
import { labelValue } from "../src/client/lib/label-value.js";
import * as m from "../src/client/lib/paraglide/messages.js";
import {
  getLocale,
  overwriteGetLocale,
} from "../src/client/lib/paraglide/runtime.js";
import {
  cachedLibraryFor,
  readLibraryCache,
  syncLibraryPublication,
  type CachedLibrary,
} from "../src/client/lib/library.js";
import { searchSongs, searchSongsLimited } from "../src/client/lib/search.js";
import {
  extractGlobalSearchSong,
  globalSearchActionsEnabled,
  globalSearchQueryMatchesLyrics,
  globalSearchResultPage,
  GLOBAL_SEARCH_PAGE_SIZE,
  nextGlobalSearchResultLimit,
  searchGlobalSongs,
} from "../src/client/lib/global-search.js";
import {
  clearCurrentSession,
  currentSessionRecordAfterJoin,
  currentSessionStore,
  persistCurrentSessionFollowing,
  prepareSessionEntryView,
  readCurrentSession,
  refreshCurrentSessionRecord,
  setCurrentSession,
  syncCurrentSessionStorageChange,
} from "../src/client/lib/current-session.js";
import {
  cachePinnedSongSource,
  loadPinnedSongSource,
} from "../src/client/lib/session-loading.js";
import {
  continuedSectionDetails,
  sectionLabel,
} from "../src/client/lib/section-label.js";
import { capoFromInput } from "../src/client/lib/capo.js";
import {
  appendSong,
  canStartSetlistSession,
  deleteSong,
  editSong,
  InvalidSetlistCapoError,
  InvalidSetlistPathError,
  newSetlistPath,
  normalizeSetlistPath,
  parseSetlistDraft,
  relocateSetlistReferences,
  referenceForSong,
  reorderSong,
} from "../src/client/lib/setlist.js";
import {
  applySessionMessage,
  loadPendingPlanEdit,
  clearSessionSnapshot,
  clearSessionEntryViewSetting,
  clampSlideSection,
  confirmedPlanEntryId,
  completedSessionPlanPreloadKey,
  isEndedJoinError,
  isRevokedJoinError,
  isEditableKeyboardTarget,
  hasKeyboardModifiers,
  isInteractiveKeyboardTarget,
  loadSessionSnapshot,
  pageDirectionFromKeyboardEvent,
  mergePlanKeyCapoDraft,
  nextSessionEntryId,
  pendingPlanEntriesAfterAcknowledgement,
  preloadSessionPlan,
  rememberSessionEntryViewSettings,
  savePendingPlanEdit,
  saveSessionSnapshot,
  sessionEntryViewSettings,
  sessionEntryViewSettingsKey,
  sessionPlanContentKey,
  sessionPlanEntryFromCurrentHead,
  sessionPlanEntryFromSource,
  sessionSnapshotPlanChanged,
  sessionSnapshotStorageKey,
  shouldIgnoreSessionShortcut,
  sessionSlideSection,
  sessionSlideSourcePosition,
  sessionEntryTitle,
  sessionSongContent,
  appendPlanEntryOnce,
  sessionSongActions,
  sessionPlanRowActions,
  sessionSongKey,
  viewedEntryAfterLiveChange,
} from "../src/client/lib/session-state.js";
import {
  clampKeyTranspose,
  chordNameStyleFromStorage,
  compatibleKeyOptions,
  defaultSongFontSize,
  displayedSongKey,
  effectiveSourceKey,
  keyTransposition,
  keyTransposeOptionLabel,
  keyTransposeOptions,
  isScoreOnlySong,
  layoutChordLine,
  computeChordLineSpacing,
  layoutChordWords,
  segmentLyricText,
  notationForChordNameStyle,
  projectorCommentText,
  scoreEngravingWidth,
  scoreMetadataFontFormat,
  scoreZoomFactor,
  scoreZoomFromStorage,
  songFontSizeFromStorage,
  transposeForCapo,
  transposeForKeyAndCapo,
  transposeSongKey,
} from "../src/client/lib/song-layout.js";
import {
  IndexedDbPublicationStore,
  transactionResult,
} from "../src/client/lib/storage.js";
import { cacheOnlineSetlistContent } from "../src/client/lib/setlist-loading.js";

describe("client helpers", () => {
  function uiJsonBody(
    index: string,
    base: string,
    features: { account?: boolean; sessions?: false | { urls: string[] } } = {},
  ): string {
    return JSON.stringify({
      libraries: { index, base },
      features: {
        account: features.account ?? false,
        sessions: features.sessions ?? false,
        localFiles: true,
        browserLibraries: true,
        localSessions: true,
      },
    });
  }

  it("builds paged query URLs without mutating the source URL", () => {
    expect(buildPagedListUrl("/api/auth/users?active=1", "Zoë", 50, 200)).toBe(
      "/api/auth/users?active=1&q=Zo%C3%AB&offset=50&limit=200",
    );
  });

  it("replaces existing paging parameters and preserves URL fragments", () => {
    expect(
      buildPagedListUrl(
        "/api/auth/users?active=1&q=old&offset=8&limit=10#first",
        "last name",
        50,
        200,
      ),
    ).toBe("/api/auth/users?active=1&q=last%20name&offset=50&limit=200#first");
  });

  it("validates projector settings from local storage", () => {
    expect(parseProjectorSettings("{broken")).toEqual(
      DEFAULT_PROJECTOR_SETTINGS,
    );
    expect(
      parseProjectorSettings({
        title: "header",
        background: { kind: "library", library: "choir", path: "wall.svg" },
        dim: 0.7,
      }),
    ).toEqual({
      title: "header",
      background: { kind: "library", library: "choir", path: "wall.svg" },
      dim: 0.7,
    });
    expect(
      parseProjectorSettings({
        title: "other",
        background: { kind: "library", library: "", path: "" },
        dim: 0.9,
      }),
    ).toEqual(DEFAULT_PROJECTOR_SETTINGS);
    expect(parseProjectorSettings({ title: "start" }).title).toBe("off");
  });

  it("validates OBS overlay options and applies documented defaults", () => {
    expect(parseObsOptions("")).toEqual(DEFAULT_OBS_OPTIONS);
    expect(
      parseObsOptions(
        "?layout=full&size=64&align=left&color=%23aabbcc&outline=0&chords=1&status=0",
      ),
    ).toEqual({
      layout: "full",
      size: 64,
      align: "left",
      color: "#aabbcc",
      outline: false,
      chords: true,
      status: false,
    });
    expect(parseObsOptions("?size=11&color=red&layout=unknown")).toEqual(
      DEFAULT_OBS_OPTIONS,
    );
  });

  it("toggles ordered role tiers cleanly", () => {
    expect(
      toggleDirectRight("library:private", ["owner"], "owner", false),
    ).toEqual(["editor"]);
    expect(
      toggleDirectRight("library:private", ["editor"], "editor", false),
    ).toEqual(["viewer"]);
    expect(
      toggleDirectRight("library:private", ["viewer"], "viewer", false),
    ).toEqual([]);
    expect(
      toggleDirectRight("session:room", ["operator"], "operator", false),
    ).toEqual(["follower"]);
    expect(
      toggleDirectRight("library:private", ["owner", "viewer"], "owner", false),
    ).toEqual(["viewer", "editor"]);
  });

  it("labels roles by scope in English and French", () => {
    const labels = [
      ["admin", "server", "Administer server", "Administrer le serveur"],
      [
        "createLibraries",
        "server",
        "Create libraries",
        "Créer des bibliothèques",
      ],
      ["createSessions", "server", "Create sessions", "Créer des sessions"],
      ["viewer", "library:private", "Viewer", "Lecteur"],
      ["editor", "library:private", "Editor", "Éditeur"],
      ["owner", "library:private", "Owner", "Propriétaire"],
      ["follower", "session:room", "Follower", "Participant"],
      ["operator", "session:room", "Operator", "Opérateur"],
      ["host", "session:room", "Host", "Responsable"],
      [
        "cast",
        "displayGroup:g1",
        "Cast to displays",
        "Diffuser vers les écrans",
      ],
    ] as const;
    const storedLocale = getLocale();
    try {
      overwriteGetLocale(() => "en");
      for (const [right, scope, english] of labels)
        expect(rightLabel(right, scope)).toBe(english);
      overwriteGetLocale(() => "fr");
      for (const [right, scope, , french] of labels)
        expect(rightLabel(right, scope)).toBe(french);
    } finally {
      overwriteGetLocale(() => storedLocale);
    }
  });

  it("keeps downloaded lyrics when caching the pinned snapshot fails", async () => {
    const store = {
      getSnapshot: vi.fn().mockResolvedValue(undefined),
      putSnapshot: vi.fn().mockRejectedValue(new Error("quota exceeded")),
    } as unknown as IndexedDbPublicationStore;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(
        loadPinnedSongSource(
          "choir",
          "song.cho",
          "a".repeat(40),
          store,
          async () => new Response("Downloaded lyrics"),
        ),
      ).resolves.toBe("Downloaded lyrics");
      expect(store.putSnapshot).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("opens a searched session song from its cached pinned snapshot offline", async () => {
    const commit = "b".repeat(40);
    const path = "song.cho";
    const text = "{title: Cached song}\n[C]Offline lyrics";
    const bytes = new TextEncoder().encode(text);
    const snapshots = new Map<string, Uint8Array>();
    const store = {
      getSnapshot: vi.fn(async (revision: string, filePath: string) =>
        snapshots.get(`${revision}\0${filePath}`),
      ),
      putSnapshot: vi.fn(
        async (revision: string, filePath: string, value: Uint8Array) => {
          snapshots.set(`${revision}\0${filePath}`, new Uint8Array(value));
        },
      ),
    } as unknown as IndexedDbPublicationStore;

    await cachePinnedSongSource(path, commit, bytes, store);
    const fetcher = vi.fn(async () => {
      throw new Error("offline");
    });

    await expect(
      loadPinnedSongSource("choir", path, commit, store, fetcher),
    ).resolves.toBe(text);
    expect(store.putSnapshot).toHaveBeenCalledWith(commit, path, bytes);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("looks up cached libraries and rights without inherited keys", () => {
    const constructorLibrary: CachedLibrary = {
      songs: [],
      setlists: [{ path: "constructor", title: "Constructor" }],
    };
    const protoLibrary: CachedLibrary = {
      songs: [],
      setlists: [{ path: "__proto__", title: "Prototype" }],
    };
    const contents = new Map([
      ["constructor", constructorLibrary],
      ["__proto__", protoLibrary],
    ]);

    expect(cachedLibraryFor(contents, "constructor")).toBe(constructorLibrary);
    expect(cachedLibraryFor(contents, "__proto__")).toBe(protoLibrary);
    expect(cachedLibraryFor(contents, "toString")).toEqual({
      songs: [],
      setlists: [],
    });
    expect(
      hasLibraryRight(
        JSON.parse('{"__proto__":["edit"]}') as Record<string, string[]>,
        "__proto__",
        "edit",
      ),
    ).toBe(true);
    expect(
      hasLibraryRight({ constructor: ["edit"] }, "constructor", "edit"),
    ).toBe(true);
    expect(hasLibraryRight({}, "constructor", "edit")).toBe(false);
  });

  it("maps server rights and scope-management status into API config", async () => {
    vi.stubGlobal("window", {
      location: { href: "https://musicociel.test/musicociel/#/" },
    });
    const fetcher = async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/ui.json"))
        return new Response(
          uiJsonBody("/api/libraries", "/api/libraries/", { account: true }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      return new Response(
        JSON.stringify({
          canManageAccess: true,
          rights: {
            server: [],
            libraries: { choir: ["viewer", "editor"] },
            displayGroups: { stage: ["cast"] },
          },
        }),
        { status: 200 },
      );
    };
    let config: Awaited<ReturnType<typeof loadApiConfig>>;
    try {
      config = await loadApiConfig(fetcher);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(config.roles).toEqual({
      server: [],
      libraries: { choir: ["viewer", "editor"] },
      displayGroups: { stage: ["cast"] },
    });
    expect(config.rights).toEqual({
      server: [],
      libraries: { choir: ["viewer", "editor"] },
      displayGroups: { stage: ["cast"] },
    });
    expect(config.canManageAccess).toBe(true);
    expect(config.superuser).toBe(false);
  });

  it("uses static defaults when ui.json is missing", async () => {
    vi.stubGlobal("window", {
      location: { href: "https://musicociel.test/musicociel/#/join" },
    });
    const requests: string[] = [];
    try {
      await expect(
        loadUiConfig(async (input) => {
          requests.push(String(input));
          return new Response("", { status: 404 });
        }),
      ).resolves.toEqual(STATIC_UI_CONFIG);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(requests).toEqual(["https://musicociel.test/musicociel/ui.json"]);
  });

  it("returns anonymous API defaults without requesting server config", async () => {
    vi.stubGlobal("window", {
      location: { href: "https://musicociel.test/musicociel/#/" },
    });
    const requests: string[] = [];
    try {
      const config = await loadApiConfig(async (input) => {
        requests.push(String(input));
        return new Response(uiJsonBody("./catalog.json", "./songs/"), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });
      expect(config.allowGitAccess).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(requests).toEqual(["https://musicociel.test/musicociel/ui.json"]);
  });

  it("accepts plain-text ui.json and rejects an HTML fallback", async () => {
    vi.stubGlobal("window", {
      location: { href: "https://musicociel.test/musicociel/#/" },
    });
    try {
      await expect(
        loadUiConfig(
          async () =>
            new Response(uiJsonBody("./catalog.json", "./songs/"), {
              status: 200,
              headers: { "content-type": "text/plain; charset=utf-8" },
            }),
        ),
      ).resolves.toEqual({
        libraries: { index: "./catalog.json", base: "./songs/" },
        features: {
          account: false,
          sessions: false,
          localFiles: true,
          browserLibraries: true,
          localSessions: true,
        },
      });
      await expect(
        loadUiConfig(
          async () =>
            new Response("<html>fallback</html>", {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }),
        ),
      ).resolves.toEqual(STATIC_UI_CONFIG);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("resolves configured library URLs against ui.json and encodes names", async () => {
    vi.stubGlobal("window", {
      location: { href: "https://musicociel.test/musicociel/#/lib/demo" },
    });
    const requests: string[] = [];
    const customUi = async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return String(input).endsWith("/ui.json")
        ? new Response(uiJsonBody("./catalog.json", "./songs/"), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : new Response("[]", {
            status: 200,
            headers: { "content-type": "application/json" },
          });
    };
    try {
      await loadUiConfig(customUi);
      await loadLibraries(customUi);
      expect(requests).toEqual([
        "https://musicociel.test/musicociel/ui.json",
        "https://musicociel.test/musicociel/catalog.json",
      ]);
      expect(libraryBaseUrl("choir band")).toBe(
        "https://musicociel.test/musicociel/songs/choir%20band/",
      );
      expect(libraryFileUrl("choir band", "songs/My Song.cho")).toBe(
        "https://musicociel.test/musicociel/songs/choir%20band/files/songs/My%20Song.cho",
      );
      await loadUiConfig(
        async () =>
          new Response(uiJsonBody("./publications.json", "./publications/"), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the server library path in Node", () => {
    expect(libraryBaseUrl("demo")).toBe("/api/libraries/demo/");
    expect(libraryFileUrl("demo", "songs/My Song.cho")).toBe(
      "/api/libraries/demo/files/songs/My%20Song.cho",
    );
  });

  it("uses phone and desktop defaults for song font size", () => {
    expect(defaultSongFontSize(390)).toBe(20);
    expect(defaultSongFontSize(639)).toBe(20);
    expect(defaultSongFontSize(640)).toBe(24);
    expect(songFontSizeFromStorage("9", 24)).toBe(10);
    expect(songFontSizeFromStorage("42", 24)).toBe(40);
    expect(songFontSizeFromStorage("invalid", 24)).toBe(24);
  });

  it("detects songs that can render as engraved scores", () => {
    expect(
      isScoreOnlySong(parse("{start_of_abc}\nX:1\nK:G\nGAB|\n{end_of_abc}")),
    ).toBe(true);
    expect(isScoreOnlySong(parse("[C]hello"))).toBe(false);
    expect(isScoreOnlySong(undefined)).toBe(false);
  });

  it("normalizes independent score zoom values", () => {
    expect(scoreZoomFromStorage(null)).toBe(100);
    expect(scoreZoomFromStorage("55")).toBe(60);
    expect(scoreZoomFromStorage("104")).toBe(100);
    expect(scoreZoomFromStorage("150")).toBe(150);
    expect(scoreZoomFromStorage("250")).toBe(200);
    expect(scoreZoomFromStorage("invalid", 140)).toBe(140);
    expect(scoreZoomFactor(150)).toBe(1.5);
    expect(scoreEngravingWidth(300, 150)).toBe(200);
    expect(scoreEngravingWidth(300, 60)).toBe(500);
    expect(scoreEngravingWidth(0, 100)).toBe(0);
    expect(scoreMetadataFontFormat(200).titlefont).toBe(10);
    expect(scoreMetadataFontFormat(60).composerfont).toBeCloseTo(70 / 3);
  });

  it("exposes comment-only sections to projector captions", () => {
    const song = parse("[C]A lyric line\n\n{comment: Hold for the response}\n");
    const section = sections(song).find((item) => item.type === "comment");
    expect(section).toBeDefined();
    expect(projectorCommentText(song, section!)).toBe("Hold for the response");

    const verse = parse(
      [
        "{start_of_verse}",
        "[C]A verse line",
        "",
        "{comment: Hold for the response}",
        "{end_of_verse}",
      ].join("\n"),
    );
    const commentOnlyVerse = sections(verse).find(
      (item) => item.type === "verse" && item.label === "Hold for the response",
    );
    expect(commentOnlyVerse).toBeDefined();
    expect(projectorCommentText(verse, commentOnlyVerse!)).toBe(
      "Hold for the response",
    );

    const emptySong = parse("");
    expect(
      sections(emptySong).map((emptySection) =>
        projectorCommentText(emptySong, emptySection),
      ),
    ).toEqual([]);
  });

  it("uses route patterns rather than nested path names for immersive pages", () => {
    expect(isImmersiveRoute("/session/[room]")).toBe(true);
    expect(isImmersiveRoute("/lib/[library]/song/[...path]")).toBe(true);
    expect(isImmersiveRoute("/lib/[library]/edit/[...path]")).toBe(true);
    expect(isImmersiveRoute("/lib/[library]/setlist/[...path]")).toBe(true);
    expect(isImmersiveRoute(null)).toBe(false);
  });

  it("keeps the editor save disabled until its source has loaded", () => {
    expect(isEditorSaveReady(true, false)).toBe(false);
    expect(isEditorSaveReady(false, false)).toBe(false);
    expect(isEditorSaveReady(false, true)).toBe(true);
  });

  it("adds .cho when a new song path is not recognized by library scanning", () => {
    expect(ensureChordProExtension("songs/new-song")).toBe(
      "songs/new-song.cho",
    );
    for (const path of [
      "songs/song.cho",
      "songs/song.crd",
      "songs/song.chopro",
      "songs/song.chordpro",
      "songs/song.pro",
    ]) {
      expect(ensureChordProExtension(path)).toBe(path);
    }
    expect(ensureChordProExtension("songs/notes.txt")).toBe(
      "songs/notes.txt.cho",
    );
  });

  it("syncs a library publication and records its head before cache reads", async () => {
    const store = new MemoryPublicationStore();
    const head = "b".repeat(40);
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            format: 1,
            version: "a".repeat(40),
            files: [],
          }),
          { status: 200 },
        ),
    );
    await syncLibraryPublication(
      { name: "demo", head },
      store,
      "http://musicociel.test",
      fetcher,
    );
    expect(fetcher).toHaveBeenCalledWith(
      new URL("http://musicociel.test/api/libraries/demo/publication.json"),
      { cache: "no-cache" },
    );
    expect(await store.getMeta("head")).toBe(head);
  });

  it("fetches the library's current head without using a cached response", async () => {
    const head = "b".repeat(40);
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify([{ name: "demo", head }]), {
          status: 200,
        }),
    );

    await expect(getCurrentLibraryHead("demo", fetcher)).resolves.toBe(head);
    expect(fetcher).toHaveBeenCalledWith("/api/libraries", {
      cache: "no-store",
    });
  });

  it("ignores session shortcuts from editable keyboard targets", () => {
    for (const tagName of ["INPUT", "SELECT", "TEXTAREA"]) {
      expect(isEditableKeyboardTarget({ tagName })).toBe(true);
    }
    expect(
      isEditableKeyboardTarget({ tagName: "DIV", isContentEditable: true }),
    ).toBe(true);
    expect(
      isEditableKeyboardTarget({ tagName: "DIV", isContentEditable: false }),
    ).toBe(false);
    expect(isEditableKeyboardTarget(null)).toBe(false);
    expect(isInteractiveKeyboardTarget({ tagName: "BUTTON" })).toBe(true);
    expect(isInteractiveKeyboardTarget({ tagName: "DIV" })).toBe(false);
    expect(shouldIgnoreSessionShortcut({ tagName: "INPUT" }, "PageDown")).toBe(
      true,
    );
    expect(shouldIgnoreSessionShortcut({ tagName: "BUTTON" }, "PageDown")).toBe(
      false,
    );
    expect(shouldIgnoreSessionShortcut({ tagName: "BUTTON" }, "Enter")).toBe(
      true,
    );
    expect(
      shouldIgnoreSessionShortcut(
        {
          tagName: "BUTTON",
          closest: (selector) =>
            selector === '[role="dialog"],[role="menu"],[role="listbox"]'
              ? {}
              : null,
        },
        "PageDown",
      ),
    ).toBe(true);
  });

  it("keeps browser fetch bound when passed as an options callback", async () => {
    const fetchMock = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const options = { fetch: browserFetch };
      const response = await options.fetch("/test");
      expect(response.status).toBe(200);
      expect(fetchMock.mock.contexts[0]).toBe(globalThis);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("treats any HTTP response as reachable and network errors as offline", async () => {
    const requests: string[] = [];
    expect(
      await checkServerReachability(async (input) => {
        requests.push(String(input));
        return new Response("unavailable", { status: 503 });
      }),
    ).toEqual({ reachable: true });
    expect(requests).toEqual(["/ui.json"]);
    expect(
      await checkServerReachability(async () => {
        throw new Error("Failed to fetch");
      }),
    ).toMatchObject({
      reachable: false,
      error: { message: "Failed to fetch" },
    });
  });

  it("checks new library paths before issuing a PUT", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const result = await putNewLibraryFile(
      "demo",
      "songs/new.cho",
      { body: "song" },
      async (input, init) => {
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
        });
        return calls.length === 1
          ? new Response(null, { status: 404 })
          : new Response(JSON.stringify({ commit: "abc" }));
      },
    );
    expect(result).toMatchObject({ exists: false });
    expect(calls.map(({ method }) => method)).toEqual(["GET", "PUT"]);

    const existingCalls: string[] = [];
    const existing = await putNewLibraryFile(
      "demo",
      "songs/already.cho",
      { body: "overwrite" },
      async (input) => {
        existingCalls.push(String(input));
        return new Response("song");
      },
    );
    expect(existing).toEqual({ exists: true });
    expect(existingCalls).toEqual([
      "/api/libraries/demo/files/songs/already.cho",
    ]);
  });

  it("reloads conflict text from the same library head used as its base", async () => {
    const calls: string[] = [];
    await expect(
      readLibraryFileAtHead("demo", "songs/song.cho", async (input) => {
        calls.push(String(input));
        if (calls.length === 1)
          return new Response(
            JSON.stringify([{ name: "demo", head: "a".repeat(40) }]),
          );
        return new Response("latest source");
      }),
    ).resolves.toEqual({
      commit: "a".repeat(40),
      text: "latest source",
    });
    expect(calls).toEqual([
      "/api/libraries",
      `/api/libraries/demo/at/${"a".repeat(40)}/songs/song.cho`,
    ]);
  });

  it("reads the commit returned by a successful library write", async () => {
    await expect(
      commitFromWriteResponse(
        new Response(JSON.stringify({ commit: "new-head" })),
      ),
    ).resolves.toBe("new-head");
  });

  it("uses a selected LAN origin for loopback follow links", () => {
    const urls = usableServerUrls([
      "http://192.168.1.12:8080/",
      "http://192.168.1.13:8080/",
      "https://invalid.example/",
      "not a URL",
    ]);
    expect(urls).toEqual([
      "http://192.168.1.12:8080",
      "http://192.168.1.13:8080",
    ]);
    expect(isLoopbackHostname("localhost")).toBe(true);
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("[::1]")).toBe(true);
    expect(isLoopbackHostname("musicociel.example")).toBe(false);
    expect(
      preferredServerUrl(
        ["http://127.0.0.1:8080/", "http://192.168.1.12:8080/"],
        "http://localhost:8080",
      ),
    ).toBe("http://192.168.1.12:8080");
    expect(
      buildAccessLinkUrl(
        "secret",
        "http://localhost:8080",
        "localhost",
        "http://192.168.1.12:8080",
      ),
    ).toBe("http://192.168.1.12:8080/auth/join?p=secret");
    expect(
      buildAccessLinkUrl(
        "secret",
        "https://musicociel.example",
        "musicociel.example",
        "http://192.168.1.12:8080",
      ),
    ).toBe("https://musicociel.example/auth/join?p=secret");
    expect(
      buildAccessLinkUrl(
        "secret",
        "https://musicociel.example",
        "musicociel.example",
        undefined,
        "projector",
      ),
    ).toBe("https://musicociel.example/auth/join?p=secret&display=projector");
    expect(
      buildAccessLinkUrl(
        "secret",
        "https://musicociel.example",
        "musicociel.example",
        undefined,
        "obs",
      ),
    ).toBe("https://musicociel.example/auth/join?p=secret&display=obs");
    expect(
      buildAccessLinkUrl(
        "secret",
        "http://[::1]:8080",
        "[::1]",
        "http://192.168.1.12:8080",
      ),
    ).toBe("http://192.168.1.12:8080/auth/join?p=secret");
  });

  it("uses cached song content offline but evicts it after an online 404", async () => {
    const cachedBytes = new TextEncoder().encode("cached song");
    const getCached = vi.fn(async () => cachedBytes);
    const deleteCached = vi.fn(async () => {});

    await expect(
      resolveSongContent(
        new Response("gone", { status: 404 }),
        getCached,
        deleteCached,
      ),
    ).rejects.toBeInstanceOf(SongNotFoundError);
    expect(getCached).not.toHaveBeenCalled();
    expect(deleteCached).toHaveBeenCalledOnce();
    expect(m.songNoLongerExists({}, { locale: "en" })).toBe(
      "This song no longer exists",
    );
    expect(m.songNoLongerExists({}, { locale: "fr" })).toBe(
      "Ce chant n’existe plus",
    );

    await expect(
      resolveSongContent(undefined, getCached, deleteCached),
    ).resolves.toEqual({ text: "cached song", offline: true });
  });

  it("writes online song content and commit metadata through to the cache", async () => {
    const store = new IndexedDbPublicationStore("online-song-cache-test");
    const oldBytes = new TextEncoder().encode("old song");
    const nextBytes = new TextEncoder().encode("edited song");
    const commit = "a".repeat(40);
    await store.put("song.cho", oldBytes, sha256(oldBytes));

    const content = await resolveSongContent(
      new Response(nextBytes, { headers: { etag: `"${commit}"` } }),
      async () => (await store.get("song.cho"))?.bytes,
      async () => store.delete("song.cho"),
      (bytes, response) =>
        cacheOnlineSongContent(
          store,
          "song.cho",
          bytes,
          response.headers.get("etag"),
        ),
    );

    expect(content).toEqual({ text: "edited song", offline: false });
    const cached = await store.get("song.cho");
    expect(cached?.bytes).toEqual(nextBytes);
    expect(cached?.sha256).toBe(sha256(nextBytes));
    expect(cached?.version).toBe(commit);
    expect(await store.getSnapshot(commit, "song.cho")).toEqual(nextBytes);
    await store.close();
  });

  it("shows a hint only when the server advertises loopback URLs only", () => {
    expect(onlyLoopbackServerUrls(["http://127.0.0.1:8080"])).toBe(true);
    expect(onlyLoopbackServerUrls(["http://localhost:8080"])).toBe(true);
    expect(
      onlyLoopbackServerUrls([
        "http://127.0.0.1:8080",
        "http://192.168.1.12:8080",
      ]),
    ).toBe(false);
    expect(onlyLoopbackServerUrls([])).toBe(false);
    expect(m.loopbackServerHint({}, { locale: "en" }).toLowerCase()).toContain(
      "phones",
    );
    expect(m.loopbackServerHint({}, { locale: "fr" })).toContain("téléphones");
  });

  it("accepts capo input only as an integer from -11 through 11", () => {
    expect(capoFromInput("0")).toBe(0);
    expect(capoFromInput("-11")).toBe(-11);
    expect(capoFromInput("11")).toBe(11);
    for (const invalid of ["", "-12", "1.5", "12", "NaN"]) {
      expect(capoFromInput(invalid)).toBeUndefined();
    }
  });

  it("does not navigate beyond the first or last session song", () => {
    const plan = [{ id: "one" }, { id: "two" }, { id: "three" }];
    expect(nextSessionEntryId(plan, "one", -1)).toBeUndefined();
    expect(nextSessionEntryId(plan, "three", 1)).toBeUndefined();
    expect(nextSessionEntryId(plan, "two", -1)).toBe("one");
    expect(nextSessionEntryId(plan, "two", 1)).toBe("three");
  });

  it("keeps the viewed song stable when the local view is not following", () => {
    const plan = [{ id: "one" }, { id: "two" }, { id: "three" }];
    expect(viewedEntryAfterLiveChange("one", true, "two", plan)).toBe("two");
    expect(viewedEntryAfterLiveChange("one", false, "one", plan)).toBe("one");
    expect(viewedEntryAfterLiveChange("three", false, "two", plan)).toBe(
      "three",
    );
    expect(viewedEntryAfterLiveChange("one", false, "two", plan)).toBe("one");
    expect(viewedEntryAfterLiveChange("one", false, "one", plan)).toBe("one");
    expect(viewedEntryAfterLiveChange("one", false, "three", plan)).toBe("one");
    expect(viewedEntryAfterLiveChange("missing", false, "two", plan)).toBe(
      "two",
    );
  });

  it("chooses session song actions from the plan and available rights", () => {
    const plan = [
      {
        id: "live",
        library: "demo",
        path: "song.cho",
        commit: "a".repeat(40),
      },
      {
        id: "middle",
        library: "demo",
        path: "other.cho",
        commit: "b".repeat(40),
      },
      {
        id: "duplicate",
        library: "demo",
        path: "song.cho",
        commit: "c".repeat(40),
      },
    ];
    const song = { library: "demo", path: "song.cho" };

    expect(
      sessionSongActions(plan, "live", song, ["editPlan", "setSong"]),
    ).toEqual({
      inPlan: true,
      addToPlan: true,
      addAndMakeCurrent: false,
      makeCurrent: true,
      makeCurrentEntryId: "duplicate",
    });
    expect(
      sessionSongActions(plan, "duplicate", song, ["editPlan", "setSong"]),
    ).toMatchObject({ makeCurrentEntryId: "live" });
    expect(
      sessionSongActions(plan, undefined, song, ["editPlan", "setSong"]),
    ).toMatchObject({ makeCurrentEntryId: "live" });
  });

  it("targets each session plan row's own entry", () => {
    expect(
      sessionPlanRowActions({ id: "duplicate" }, "live", ["setSong"]),
    ).toMatchObject({
      makeCurrent: true,
      makeCurrentEntryId: "duplicate",
    });
    expect(
      sessionPlanRowActions({ id: "live" }, "live", ["setSong"]),
    ).toMatchObject({ makeCurrent: false });
    expect(
      sessionPlanRowActions({ id: "duplicate" }, "live", []),
    ).toMatchObject({ makeCurrent: false });
  });

  it("does not append the same pending plan entry after a rejoin", () => {
    const entry: SessionPlanEntry = {
      id: "pending-entry",
      library: "e2e",
      path: "amazing-grace.cho",
      commit: "a".repeat(40),
    };

    expect(appendPlanEntryOnce([], entry)).toEqual([entry]);
    expect(appendPlanEntryOnce([entry], entry)).toBeUndefined();
  });

  it("permits Add and make current only for unplanned songs with both rights", () => {
    const plan = [
      {
        id: "one",
        library: "demo",
        path: "one.cho",
        commit: "a".repeat(40),
      },
    ];

    expect(
      sessionSongActions(plan, "one", { library: "demo", path: "new.cho" }, [
        "editPlan",
        "setSong",
      ]),
    ).toEqual({
      inPlan: false,
      addToPlan: true,
      addAndMakeCurrent: true,
      makeCurrent: false,
    });
    expect(
      sessionSongActions(plan, "one", { library: "demo", path: "new.cho" }, [
        "editPlan",
      ]),
    ).toMatchObject({
      addToPlan: true,
      addAndMakeCurrent: false,
      makeCurrent: false,
    });
    expect(
      sessionSongActions(plan, "one", { library: "demo", path: "new.cho" }, [
        "setSong",
      ]),
    ).toMatchObject({
      addToPlan: false,
      addAndMakeCurrent: false,
      makeCurrent: false,
    });
    expect(
      sessionSongActions(plan, "one", { library: "demo", path: "one.cho" }, [
        "editPlan",
      ]),
    ).toMatchObject({
      addToPlan: true,
      addAndMakeCurrent: false,
      makeCurrent: false,
    });
  });

  it("keys preload content by unique library, path, and commit", () => {
    const plan = [
      { id: "one", library: "demo", path: "one.cho", commit: "a" },
      { id: "two", library: "demo", path: "two.cho", commit: "b" },
    ];
    expect(sessionPlanContentKey(plan)).toBe(
      sessionPlanContentKey([...plan].reverse()),
    );
    expect(
      sessionPlanContentKey([{ ...plan[0]!, commit: "changed" }, plan[1]!]),
    ).not.toBe(sessionPlanContentKey(plan));
  });

  it("merges only changed key and capo drafts onto the latest plan entry", () => {
    const opened = { key: "G", capo: 2 };
    const latest = {
      id: "one",
      library: "demo",
      path: "song.cho",
      commit: "a".repeat(40),
      key: "A",
      capo: 4,
    };

    expect(
      mergePlanKeyCapoDraft(latest, opened, { key: "G", capo: 3 }),
    ).toEqual({ ...latest, capo: 3 });
    expect(
      mergePlanKeyCapoDraft(latest, opened, { key: "D", capo: 2 }),
    ).toEqual({ ...latest, key: "D" });
  });

  it("clamps slides and only uses the slide attached to the live entry", () => {
    expect(clampSlideSection(-1, 4)).toBe(0);
    expect(clampSlideSection(1.8, 4)).toBe(1);
    expect(clampSlideSection(9, 4)).toBe(3);
    expect(clampSlideSection(2, 0)).toBe(0);
    expect(
      sessionSlideSection(
        { entry: "one", slide: { entry: "one", section: 2 } },
        "one",
      ),
    ).toBe(2);
    expect(
      sessionSlideSection(
        { entry: "one", slide: { entry: "two", section: 3 } },
        "one",
      ),
    ).toBe(0);
    expect(
      sessionSlideSection(
        { entry: "one", slide: { entry: "one", section: 2 } },
        "two",
      ),
    ).toBe(0);
    expect(
      sessionSlideSourcePosition(
        {
          entry: "one",
          slide: { entry: "one", section: 2, sourcePosition: 42 },
        },
        "one",
      ),
    ).toBe(42);
    expect(
      sessionSlideSourcePosition(
        {
          entry: "one",
          slide: { entry: "two", section: 2, sourcePosition: 42 },
        },
        "one",
      ),
    ).toBeUndefined();
    expect(
      sessionSlideSourcePosition(
        { entry: "one", slide: { entry: "one", section: 2 } },
        "one",
      ),
    ).toBeUndefined();
  });

  it("separates server reachability from library endpoint errors", async () => {
    const values = new Map([
      [
        "musicociel.libraries",
        JSON.stringify([{ name: "demo", head: "a".repeat(40) }]),
      ],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    try {
      const unreachable = await loadLibraries(async () => {
        throw new Error("Failed to fetch");
      });
      expect(unreachable).toMatchObject({
        reachable: false,
        libraries: [{ name: "demo" }],
      });

      const endpointError = await loadLibraries(
        async () => new Response("unavailable", { status: 503 }),
      );
      expect(endpointError).toMatchObject({
        reachable: true,
        libraries: [{ name: "demo" }],
      });
      expect(endpointError.error).toMatchObject({ message: "HTTP 503" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stores publication files and pinned snapshots in IndexedDB", async () => {
    const databaseName = `musicociel-test-${Date.now()}`;
    const store = new IndexedDbPublicationStore("choir", databaseName);
    const bytes = new TextEncoder().encode("song");
    await store.put("song.cho", bytes, "abc", "a".repeat(40));
    await store.putSnapshot("a".repeat(40), "song.cho", bytes);

    await store.close();
    const reopened = new IndexedDbPublicationStore("choir", databaseName);
    expect(await reopened.get("song.cho")).toEqual({
      bytes,
      sha256: "abc",
      version: "a".repeat(40),
    });
    expect(await reopened.list()).toEqual(["song.cho"]);
    expect(await reopened.listMetadata()).toEqual([
      { path: "song.cho", sha256: "abc", version: "a".repeat(40) },
    ]);
    expect(await reopened.getSnapshot("a".repeat(40), "song.cho")).toEqual(
      bytes,
    );
    await reopened.writeBatch({
      writes: [
        {
          path: "batched.cho",
          bytes,
          sha256: "def",
          version: "b".repeat(40),
        },
      ],
      versionUpdates: [{ path: "song.cho", version: "b".repeat(40) }],
      removals: [],
    });
    const batchMetadata = (await reopened.listMetadata()).sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    expect(batchMetadata).toEqual([
      { path: "batched.cho", sha256: "def", version: "b".repeat(40) },
      { path: "song.cho", sha256: "abc", version: "b".repeat(40) },
    ]);
    expect((await reopened.get("song.cho"))?.version).toBe("b".repeat(40));
    await reopened.writeBatch({
      writes: [],
      versionUpdates: [],
      removals: ["batched.cho"],
    });
    expect(await reopened.list()).toEqual(["song.cho"]);
    await reopened.delete("song.cho");
    expect(await reopened.list()).toEqual([]);
    await reopened.close();
  });

  it("caches saved setlists without changing the pinned library head", async () => {
    const store = new IndexedDbPublicationStore(
      "setlist-cache",
      `musicociel-setlist-cache-${Date.now()}`,
    );
    const path = "week.setlist.musicociel";
    const bytes = new TextEncoder().encode("setlist content");
    const commit = "a".repeat(40);
    const pinnedHead = "b".repeat(40);
    await store.putMeta("head", pinnedHead);

    await cacheOnlineSetlistContent(store, path, bytes, commit);

    expect(await store.get(path)).toEqual({ bytes, sha256: sha256(bytes) });
    expect(await store.getSnapshot(commit, path)).toEqual(bytes);
    expect(await store.getMeta("head")).toBe(pinnedHead);
    await store.close();
  });

  it("keeps downloaded setlist content when cache writes fail", async () => {
    const store = {
      put: async () => {
        throw new Error("quota");
      },
      putSnapshot: async () => {
        throw new Error("quota");
      },
    } as unknown as IndexedDbPublicationStore;

    await expect(
      cacheOnlineSetlistContent(
        store,
        "week.setlist.musicociel",
        new TextEncoder().encode("downloaded setlist"),
        "a".repeat(40),
      ),
    ).resolves.toBeUndefined();
  });

  it("keeps ChordPro titles distinct from filename fallbacks", async () => {
    const store = new IndexedDbPublicationStore(
      "library-metadata",
      `musicociel-metadata-${Date.now()}`,
    );
    await store.put(
      "songs/amazing-grace.cho",
      new TextEncoder().encode("{title: Amazing Grace}\n[C]Amazing grace\n"),
      "sha",
    );
    const cache = await readLibraryCache(store);
    expect(cache.songs[0]).toMatchObject({
      title: "Amazing Grace",
      metadataTitle: "Amazing Grace",
    });
    await store.close();
  });

  it("waits for an IndexedDB transaction to commit after request success", async () => {
    const transaction = new EventTarget() as unknown as IDBTransaction;
    const request = {
      result: "saved",
      error: null,
      onsuccess: null,
      onerror: null,
    } as unknown as IDBRequest<string>;
    const result = transactionResult(transaction, request);
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    request.onsuccess?.call(
      request,
      new Event("success") as IDBRequestEventMap["success"],
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    transaction.dispatchEvent(new Event("complete"));
    await expect(result).resolves.toBe("saved");
    expect(settled).toBe(true);
  });

  it("lays chord symbols above their lyric segments", () => {
    const line = parse("[G]Amazing [C]grace").lines[0]!;
    expect(layoutChordLine(line)).toEqual([
      { chord: "G", lyrics: "Amazing " },
      { chord: "C", lyrics: "grace" },
    ]);
    expect(layoutChordWords(parse("[G]a[F#m]vant [C]other").lines[0]!)).toEqual(
      [
        {
          type: "word",
          lyrics: "avant",
          segments: [
            { chord: "G", lyrics: "a" },
            { chord: "F#m", lyrics: "vant" },
          ],
        },
        { type: "space", text: " " },
        {
          type: "word",
          lyrics: "other",
          segments: [{ chord: "C", lyrics: "other" }],
        },
      ],
    );
    expect(transposeForCapo("C", 2, 0)).toBe("D");
    expect(transposeForCapo("C", 2, 2)).toBe("C");
    expect(keyTransposition("C", "D")).toBe(2);
    expect(transposeForKeyAndCapo("C", "C", "D", 0, 0)).toBe("D");
    expect(transposeForKeyAndCapo("C", "C", "D", 0, 2)).toBe("C");
    expect(transposeForKeyAndCapo("F", "F", "Bb", 0, 0)).toBe("Bb");
    expect(transposeForKeyAndCapo("Dm", "Dm", "Em", 0, 0)).toBe("Em");
    expect(transposeForKeyAndCapo("C", "C", undefined, 0, -2)).toBe("D");
  });

  it("keeps adjacent chords inside a lyric word and separate without lyrics", () => {
    expect(layoutChordWords(parse("[G]wo[C][D]rld").lines[0]!)).toEqual([
      {
        type: "word",
        lyrics: "world",
        segments: [
          { chord: "G", lyrics: "wo" },
          { chord: "C", lyrics: "" },
          { chord: "D", lyrics: "rld" },
        ],
      },
    ]);
    expect(layoutChordWords(parse("[A]a[F][G]vant").lines[0]!)).toEqual([
      {
        type: "word",
        lyrics: "avant",
        segments: [
          { chord: "A", lyrics: "a" },
          { chord: "F", lyrics: "" },
          { chord: "G", lyrics: "vant" },
        ],
      },
    ]);
    expect(layoutChordWords(parse("[A][Asus4][A][Asus4]").lines[0]!)).toEqual(
      ["A", "Asus4", "A", "Asus4"].map((chord) => ({
        type: "word",
        lyrics: "",
        segments: [{ chord, lyrics: "" }],
      })),
    );
  });

  it("keeps chords before whitespace in their written position", () => {
    expect(layoutChordWords(parse("word [G] next").lines[0]!)).toEqual([
      {
        type: "word",
        lyrics: "word",
        segments: [{ lyrics: "word" }],
      },
      {
        type: "space",
        text: " ",
      },
      {
        type: "word",
        lyrics: " ",
        segments: [{ chord: "G", lyrics: " " }],
      },
      {
        type: "word",
        lyrics: "next",
        segments: [{ lyrics: "next" }],
      },
    ]);
  });

  it("keeps a terminal chord without lyrics in its own box", () => {
    expect(layoutChordWords(parse("word [G]").lines[0]!)).toEqual([
      {
        type: "word",
        lyrics: "word",
        segments: [{ lyrics: "word" }],
      },
      {
        type: "space",
        text: " ",
      },
      {
        type: "word",
        lyrics: "",
        segments: [{ chord: "G", lyrics: "" }],
      },
    ]);
  });

  it("adds spacing only when chords would collide or overhang the line end", () => {
    // [Laadd2/Mi]je m’envoler[Mi]ai. -> Laadd2/Mi overhangs unchorded lyrics without collision
    expect(
      computeChordLineSpacing(
        [
          { left: 0, top: 0, width: 85 },
          { left: 130, top: 0, width: 20 },
        ],
        7,
        156,
      ),
    ).toEqual({
      segmentPaddings: [0, 0],
      linePaddingEnd: 0,
    });

    // la [Sol7sus]ter[Sol7]re, [Fa] [Sol] -> all chords separated including chord-only Fa and Sol
    expect(
      computeChordLineSpacing(
        [
          { left: 20, top: 0, width: 60 },
          { left: 48, top: 0, width: 35 },
          { left: 86, top: 0, width: 20 },
          { left: 86, top: 0, width: 24 },
        ],
        7,
        86,
      ),
    ).toEqual({
      segmentPaddings: [39, 4, 27, 0],
      linePaddingEnd: 24,
    });

    // Wrapped line: chords on different visual lines do not push each other
    expect(
      computeChordLineSpacing(
        [
          { left: 180, top: 0, width: 80 },
          { left: 0, top: 48, width: 30 },
        ],
        7,
        120,
      ),
    ).toEqual({
      segmentPaddings: [0, 0],
      linePaddingEnd: 0,
    });

    // Trailing chord overhanging past the last lyric reserves linePaddingEnd
    expect(
      computeChordLineSpacing([{ left: 60, top: 0, width: 85 }], 7, 80),
    ).toEqual({
      segmentPaddings: [0],
      linePaddingEnd: 65,
    });

    // Negative viewport coordinates (earlier PagedView pages) do not trigger bogus padding
    expect(
      computeChordLineSpacing(
        [
          { left: -700, top: 0, width: 85 },
          { left: -570, top: 0, width: 20 },
        ],
        7,
        -540,
      ),
    ).toEqual({
      segmentPaddings: [0, 0],
      linePaddingEnd: 0,
    });

    // Unchorded lyrics wrapped onto a lower row omit lineContentRight -> no trailing line padding
    expect(
      computeChordLineSpacing([{ left: 200, top: 0, width: 40 }], 7, undefined),
    ).toEqual({
      segmentPaddings: [0],
      linePaddingEnd: 0,
    });
  });

  it("uses zero-width or single-space placeholders for whitespace-only chord segments", () => {
    const surrounded = layoutChordWords(parse("word [G] next").lines[0]!);
    expect(
      segmentLyricText(
        surrounded[2]!.type === "word"
          ? surrounded[2]!.segments[0]!
          : { lyrics: "" },
        surrounded,
        2,
      ),
    ).toBe("\u200b");

    const beforeSpace = layoutChordWords(parse("word[G] next").lines[0]!);
    expect(
      segmentLyricText(
        beforeSpace[1]!.type === "word"
          ? beforeSpace[1]!.segments[0]!
          : { lyrics: "" },
        beforeSpace,
        1,
      ),
    ).toBe("\u00a0");

    const lineStart = layoutChordWords(parse("[G] next").lines[0]!);
    expect(
      segmentLyricText(
        lineStart[0]!.type === "word"
          ? lineStart[0]!.segments[0]!
          : { lyrics: "" },
        lineStart,
        0,
      ),
    ).toBe("\u200b");
  });

  it("transposes solfege chords with Latin notation and respects capo", () => {
    const examples: Array<[string, number, string]> = [
      ["Do", 2, "Ré"],
      ["Ré", 2, "Mi"],
      ["Re", 2, "Mi"],
      ["Mi", 1, "Fa"],
      ["Fa", 2, "Sol"],
      ["Sol", 2, "La"],
      ["La", 2, "Si"],
      ["Si", 1, "Do"],
    ];
    for (const [chord, semitones, expected] of examples) {
      expect(
        transposeForKeyAndCapo(chord, undefined, undefined, semitones, 0),
      ).toBe(expected);
    }
    expect(transposeForKeyAndCapo("Do", "Do", "Ré", 0, 0)).toBe("Ré");
    expect(transposeForKeyAndCapo("Do", "Do", "Ré", 0, 2)).toBe("Do");
    expect(transposeForKeyAndCapo("C", "C", "D", 0, 0)).toBe("D");
    expect(transposeForKeyAndCapo("Do/La", undefined, undefined, 2, 0)).toBe(
      "Ré/Si",
    );
    expect(transposeForKeyAndCapo("A", undefined, undefined, 2, 0)).toBe("B");
  });

  it("transposes German chords with notation-aware spellings", () => {
    expect(transposeForKeyAndCapo("H", "H", undefined, 2, 0)).toBe("Cis");
    expect(transposeForKeyAndCapo("Fis", undefined, undefined, 1, 0)).toBe("G");
    expect(transposeForKeyAndCapo("E", "H", undefined, 2, 0)).toBe("F#");
    expect(transposeForKeyAndCapo("B", undefined, undefined, 2, 0)).toBe("C#");
  });

  it("validates the chord-name style and formats chords and keys on request", () => {
    expect(chordNameStyleFromStorage(null)).toBe("source");
    expect(chordNameStyleFromStorage("source")).toBe("source");
    expect(chordNameStyleFromStorage("invalid")).toBe("source");
    expect(chordNameStyleFromStorage("german")).toBe("german");
    expect(notationForChordNameStyle("source")).toBeUndefined();
    expect(notationForChordNameStyle("latin")).toBe("latin");

    expect(
      transposeForKeyAndCapo("B", undefined, undefined, 0, 0, "german"),
    ).toBe("H");
    expect(
      transposeForKeyAndCapo("Bb", undefined, undefined, 0, 0, "german"),
    ).toBe("B");
    expect(
      transposeForKeyAndCapo("B", undefined, undefined, 0, 0, "latin"),
    ).toBe("Si");
    expect(transposeForKeyAndCapo("B", undefined, undefined, 0, 0)).toBe("B");
    expect(displayedSongKey("Bb", undefined, 0, 0, "german")).toBe("B");
    expect(displayedSongKey("B", undefined, 0, 0, "latin")).toBe("Si");
  });

  it("transposes displayed solfege keys with transpose and capo", () => {
    expect(transposeSongKey("Do", 2, 0)).toBe("Ré");
    expect(transposeSongKey("Do", 2, 2)).toBe("Do");
  });

  it("displays the effective key when a key override cannot apply", () => {
    expect(displayedSongKey("C", "D", 0, 0)).toBe("D");
    expect(displayedSongKey("Dm", "F", 0, 0)).toBe("Dm");
    expect(displayedSongKey("Am", "C", 2, 1)).toBe(
      transposeSongKey("Am", 2, 1),
    );
    expect(displayedSongKey(undefined, "D", 0, 0)).toBeUndefined();
  });

  it("uses the song key as the picker source for an incompatible plan key", () => {
    expect(effectiveSourceKey("Am", "E")).toBe("Am");
    expect(effectiveSourceKey("Am", "Em")).toBe("Em");
    expect(effectiveSourceKey("Am")).toBe("Am");
  });

  it("distinguishes major and minor key suffixes", () => {
    for (const major of ["Dmaj", "Dmaj7", "DM"]) {
      expect(keyTransposition(major, "Em")).toBe(0);
    }
    for (const minor of ["Dm", "Dmin", "Dm7", "Dmi"]) {
      expect(keyTransposition(minor, "Em")).toBe(2);
    }
    expect(keyTransposition("Dm", "E")).toBe(0);
  });

  it("offers compatible key options for the source song mode", () => {
    expect(compatibleKeyOptions()).toEqual([]);
    expect(compatibleKeyOptions("not-a-key")).toEqual([]);
    expect(compatibleKeyOptions("Am")).toEqual([
      "Am",
      "Bbm",
      "Bm",
      "Cm",
      "C#m",
      "Dm",
      "Ebm",
      "Em",
      "Fm",
      "F#m",
      "Gm",
      "Abm",
    ]);
    expect(compatibleKeyOptions("A-")).toEqual(compatibleKeyOptions("Am"));
    expect(
      keyTransposeOptions("A-").find(({ value }) => value === 2),
    ).toMatchObject({ key: "Bm" });
    expect(keyTransposition("Am", "Bbm")).toBe(1);
    expect(compatibleKeyOptions("G")).toEqual([
      "C",
      "C#",
      "D",
      "Eb",
      "E",
      "F",
      "F#",
      "G",
      "Ab",
      "A",
      "Bb",
      "B",
    ]);
  });

  it("labels key transpositions in the selected chord-name notation", () => {
    expect(clampKeyTranspose(-5)).toBe(-5);
    expect(clampKeyTranspose(6)).toBe(6);
    expect(clampKeyTranspose(-6)).toBe(6);
    expect(clampKeyTranspose(7)).toBe(-5);
    expect(clampKeyTranspose(19)).toBe(-5);
    expect(clampKeyTranspose(Number.NaN)).toBe(0);

    const major = keyTransposeOptions("F");
    expect(major).toHaveLength(12);
    expect(major).toContainEqual({ value: 0, key: "F", displayKey: "F" });
    expect(major).toContainEqual({ value: 2, key: "G", displayKey: "G" });
    expect(major).toContainEqual({ value: -1, key: "E", displayKey: "E" });

    const minor = keyTransposeOptions("Am");
    expect(minor).toContainEqual({
      value: -1,
      key: "Abm",
      displayKey: "Abm",
    });
    expect(minor).toContainEqual({
      value: 2,
      key: "Bm",
      displayKey: "Bm",
    });

    const german = keyTransposeOptions("B", "german");
    expect(german).toContainEqual({
      value: 0,
      key: "B",
      displayKey: "H",
    });

    const germanFlat = keyTransposeOptions("Bb", "german");
    const germanOriginal = germanFlat.find(({ value }) => value === 0)!;
    const germanTwoSemitonesUp = germanFlat.find(({ value }) => value === 2)!;
    expect(germanOriginal).toMatchObject({ key: "Bb", displayKey: "B" });
    expect(keyTransposeOptionLabel(germanOriginal, "original")).toBe(
      "B (original)",
    );
    expect(germanTwoSemitonesUp).toMatchObject({ key: "C", displayKey: "C" });
    expect(keyTransposeOptionLabel(germanTwoSemitonesUp, "original")).toBe(
      "C (+2)",
    );

    const withoutKey = keyTransposeOptions();
    expect(withoutKey.map(({ value }) => value)).toEqual([
      -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6,
    ]);
    expect(withoutKey.every(({ key, displayKey }) => !key && !displayKey)).toBe(
      true,
    );
  });

  it("normalizes accents and case while searching titles and artists", () => {
    const songs = [
      { title: "Église en fête", artist: "Chœur" },
      { title: "Amazing Grace", artist: "Newton" },
    ];
    expect(searchSongs(songs, "eglise fete")).toEqual([songs[0]]);
    expect(searchSongs(songs, "NEWTON")).toEqual([songs[1]]);
  });

  it.each([
    { query: "je m'envolerai", title: "Je m’envolerai" },
    { query: "Je m’envolerai", title: "je m'envolerai" },
    { query: "coeur", title: "Cœur" },
    { query: "a-b", title: "a–b" },
    { query: '"quoted"', title: "«quoted»" },
    { query: "ae", title: "Æ" },
    { query: "strasse", title: "Straße" },
    { query: "wait...", title: "Wait…" },
    { query: "Jean Luc", title: "Jean\u00a0Luc" },
    { query: "Jean Luc", title: "Jean\u2009Luc" },
  ])(
    "matches normalized query '$query' with title '$title'",
    ({ query, title }) => {
      expect(searchSongs([{ title }], query)).toEqual([{ title }]);
    },
  );

  it("extracts and ranks global song search matches", () => {
    const titleMatch = extractGlobalSearchSong(
      "choir",
      "title.cho",
      "a".repeat(40),
      "{title: Église du matin}\n{artist: Choir}\n{key: G}\nAmazing grace",
    );
    const artistMatch = extractGlobalSearchSong(
      "choir",
      "artist.cho",
      "b".repeat(40),
      "{title: Morning song}\n{artist: Église}\nMorning song lyrics",
    );
    const filenameMatch = extractGlobalSearchSong(
      "choir",
      "Eglise-song.cho",
      "c".repeat(40),
      "{title: Other hymn}\nOther hymn lyrics",
    );
    const lyricMatch = extractGlobalSearchSong(
      "choir",
      "lyrics.cho",
      "d".repeat(40),
      "{title: Other song}\nÉglise in the lyrics",
    );

    expect(titleMatch).toMatchObject({
      title: "Église du matin",
      artist: "Choir",
      key: "G",
      firstLyricLine: "Amazing grace",
    });
    expect(globalSearchQueryMatchesLyrics(titleMatch, "eglise")).toBe(false);
    expect(globalSearchQueryMatchesLyrics(lyricMatch, "eglise")).toBe(true);
    expect(
      searchGlobalSongs(
        [lyricMatch, filenameMatch, artistMatch, titleMatch],
        "eglise",
      ),
    ).toEqual([titleMatch, artistMatch, filenameMatch, lyricMatch]);
  });

  it("keeps malformed OpenSong files searchable by filename without lyrics", () => {
    const malformed = extractGlobalSearchSong(
      "choir",
      "songs/broken_song.opensong",
      "e".repeat(40),
      "<song><lyrics>unfinished",
    );

    expect(malformed).toMatchObject({
      title: "broken song",
      firstLyricLine: "",
      lyrics: "",
    });
    expect(searchGlobalSongs([malformed], "broken song")).toEqual([malformed]);
  });

  it("searches escaped bracket lyrics as literal text", () => {
    const song = extractGlobalSearchSong(
      "choir",
      "literal-brackets.cho",
      "f".repeat(40),
      "Say \\[softly\\] now",
    );

    expect(song.firstLyricLine).toBe("Say [softly] now");
    expect(song.lyrics).toBe("Say [softly] now");
  });

  it("excludes grid and tab content from global lyric search", () => {
    const song = extractGlobalSearchSong(
      "choir",
      "sections.cho",
      "e".repeat(40),
      [
        "{title: Section scan}",
        "{start_of_grid}",
        "gridonlytoken",
        "{end_of_grid}",
        "{start_of_tab}",
        "tabonlytoken",
        "{end_of_tab}",
        "{start_of_verse}",
        "First sung line",
        "Second sung line",
        "{end_of_verse}",
      ].join("\n"),
    );

    expect(song.firstLyricLine).toBe("First sung line");
    expect(song.lyrics).toBe("First sung line Second sung line");
    expect(searchGlobalSongs([song], "gridonlytoken")).toEqual([]);
    expect(searchGlobalSongs([song], "tabonlytoken")).toEqual([]);
  });

  it("pages ranked global search results in groups of fifty", () => {
    const rankedResults = Array.from({ length: 125 }, (_, index) => index);
    const firstPage = globalSearchResultPage(
      rankedResults,
      GLOBAL_SEARCH_PAGE_SIZE,
    );

    expect(firstPage).toEqual(rankedResults.slice(0, 50));
    expect(globalSearchResultPage(rankedResults, firstPage.length)).toEqual(
      rankedResults.slice(0, 50),
    );
    const secondPageLimit = nextGlobalSearchResultLimit(firstPage.length);
    expect(globalSearchResultPage(rankedResults, secondPageLimit)).toEqual(
      rankedResults.slice(0, 100),
    );
    expect(nextGlobalSearchResultLimit(secondPageLimit)).toBe(150);
  });

  it("enables search actions only after the index and session plan load", () => {
    expect(globalSearchActionsEnabled(false, true)).toBe(false);
    expect(globalSearchActionsEnabled(true, false)).toBe(false);
    expect(globalSearchActionsEnabled(true, true)).toBe(true);
  });

  it("persists and clears the current session record", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const record = {
      room: "active-room",
      name: "Choir practice",
      rights: ["editPlan", "setSong"],
    };

    setCurrentSession(record, storage);
    expect(readCurrentSession(storage)).toEqual(record);
    clearCurrentSession("another-room", storage);
    expect(readCurrentSession(storage)).toEqual(record);
    clearCurrentSession(record.room, storage);
    expect(readCurrentSession(storage)).toBeNull();
  });

  it("prepares the session page to show an added or live entry", () => {
    const values = new Map([["musicociel.viewed.a room", "old"]]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };

    expect(prepareSessionEntryView("a room", "added", false, storage)).toBe(
      "/session/a%20room",
    );
    expect(JSON.parse(values.get("musicociel.viewed.a room") ?? "")).toEqual({
      entry: "added",
      following: false,
    });
    expect(prepareSessionEntryView("a room", "live", true, storage)).toBe(
      "/session/a%20room",
    );
    expect(values.has("musicociel.viewed.a room")).toBe(false);
  });

  it("refreshes current-session rights only for the stored room", () => {
    const current = {
      room: "current-room",
      name: "Current name",
      rights: ["view"],
    };
    const update = {
      room: "older-room",
      name: "Updated name",
      rights: ["view", "editPlan"],
    };

    expect(refreshCurrentSessionRecord(current, update)).toBeUndefined();
    expect(
      refreshCurrentSessionRecord(current, {
        ...update,
        room: current.room,
      }),
    ).toEqual({
      ...current,
      name: update.name,
      rights: update.rights,
    });
  });

  it("keeps a newer current session when an older room reconnects", () => {
    const roomA = {
      room: "room-a",
      name: "Room A",
      rights: ["view"],
    };
    const roomB = {
      room: "room-b",
      name: "Room B",
      rights: ["admin"],
    };
    let joinedSuccessfully = false;

    expect(
      currentSessionRecordAfterJoin(null, roomA, joinedSuccessfully),
    ).toEqual(roomA);
    joinedSuccessfully = true;

    const current = roomB;
    expect(
      currentSessionRecordAfterJoin(current, roomA, joinedSuccessfully),
    ).toBeUndefined();
    expect(current).toEqual(roomB);
  });

  it("republishes current-session storage changes from other tabs", () => {
    const observed: (ReturnType<typeof readCurrentSession> | null)[] = [];
    const unsubscribe = currentSessionStore.subscribe((record) =>
      observed.push(record),
    );
    const key = "musicociel.currentSession";
    const record = {
      room: "other-tab",
      name: "Other tab session",
      rights: ["view"],
    };

    syncCurrentSessionStorageChange(key, JSON.stringify(record));
    expect(observed.at(-1)).toEqual(record);
    syncCurrentSessionStorageChange(key, null);
    expect(observed.at(-1)).toBeNull();
    syncCurrentSessionStorageChange(key, "{");
    expect(observed.at(-1)).toBeNull();

    unsubscribe();
    syncCurrentSessionStorageChange(key, null);
  });

  it("persists following by clearing the saved local session view", () => {
    const values = new Map<string, string>([
      ["musicociel.viewed.active-room", '{"entry":"old","following":false}'],
      ["musicociel.viewed.other-room", '{"entry":"other","following":false}'],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };

    persistCurrentSessionFollowing("active-room", storage);

    expect(values.has("musicociel.viewed.active-room")).toBe(false);
    expect(values.has("musicociel.viewed.other-room")).toBe(true);
  });

  it("limits song-picker results for large libraries", () => {
    const songs = Array.from({ length: 5_000 }, (_, index) => ({
      title: `Song ${index}`,
      artist: `Artist ${index}`,
      key: "C",
    }));
    const result = searchSongsLimited(songs, "artist", 20);
    expect(result.results).toHaveLength(20);
    expect(result.results[0]).toBe(songs[0]);
    expect(result.remaining).toBe(4_980);
    expect(searchSongsLimited(songs, "artist", 0)).toMatchObject({
      results: [],
      remaining: 5_000,
    });
  });

  it("counts generated verse numbers by blocks after a leading cue", () => {
    const song = parse(
      [
        "{start_of_verse}",
        "{c: Cue}",
        "",
        "[C]Lyrics",
        "{end_of_verse}",
        "{start_of_verse}",
        "[G]Next verse",
        "{end_of_verse}",
      ].join("\n"),
    );
    const songSections = sections(song);

    expect(sectionLabel(songSections[0]!, songSections)).toBe("Cue");
    expect(sectionLabel(songSections[1]!, songSections)).toBe(
      m.sectionVerse({ number: 2 }),
    );
  });

  it("does not generate labels for unlabeled paragraph sections", () => {
    const paragraph: SongSection = {
      index: 0,
      type: "paragraph",
      label: "",
      continued: false,
      startLine: 0,
      endLine: 0,
    };
    const continuedParagraph: SongSection = {
      ...paragraph,
      index: 1,
      continued: true,
      startLine: 1,
      endLine: 1,
    };
    const songSections = [paragraph, continuedParagraph];

    expect(sectionLabel(paragraph, songSections)).toBe("");
    expect(continuedSectionDetails(continuedParagraph, songSections)).toBe(
      undefined,
    );
  });

  it.each([
    {
      name: "a labeled first block and a split third block",
      source: [
        '{start_of_verse label="Refrain A"}',
        "{c: cue}",
        "",
        "[G]First lyrics",
        "{end_of_verse}",
        "{start_of_verse}",
        "[D]Second verse",
        "{end_of_verse}",
        "{start_of_verse}",
        "[A]Third verse, first part",
        "",
        "[E]Third verse, second part",
        "{end_of_verse}",
      ].join("\n"),
      expected: [
        "Refrain A",
        m.sectionVerse({ number: 2 }),
        m.sectionVerse({ number: 3 }),
        "",
      ],
    },
    {
      name: "an unlabeled first block with a leading cue",
      source: [
        "{start_of_verse}",
        "{c: Cue}",
        "",
        "[C]First verse",
        "{end_of_verse}",
        "{start_of_verse}",
        "[G]Second verse",
        "{end_of_verse}",
      ].join("\n"),
      expected: ["Cue", m.sectionVerse({ number: 2 })],
    },
  ])("numbers verse blocks across $name", ({ source, expected }) => {
    const song = parse(source);
    const songSections = sections(song);

    expect(
      songSections.map((section) => sectionLabel(section, songSections)),
    ).toEqual(expected);
  });

  it("formats French label punctuation and generated section labels", () => {
    const song = parse(
      [
        "{start_of_verse}",
        "First verse",
        "",
        "Verse continuation",
        "{end_of_verse}",
        "{start_of_verse}",
        "Second verse",
        "{end_of_verse}",
        "{start_of_chorus}",
        "Chorus",
        "{end_of_chorus}",
        "{start_of_bridge}",
        "Bridge",
        "{end_of_bridge}",
        '{start_of_verse label="Verse 1"}',
        "Explicit label",
        "{end_of_verse}",
      ].join("\n"),
    );
    const songSections = sections(song);
    const storedLocale = getLocale();
    try {
      overwriteGetLocale(() => "fr");
      expect(m.key()).toBe("Tonalité");
      expect(labelValue(m.key(), "G")).toBe("Tonalité : G");
      expect(
        songSections.map((section) => sectionLabel(section, songSections)),
      ).toEqual(["Couplet 1", "", "Couplet 2", "Refrain", "Pont", "Verse 1"]);
      expect(
        sectionLabel(
          {
            index: 1,
            type: "verse",
            label: "Middle note",
            continued: true,
            startLine: 3,
            endLine: 3,
          },
          songSections,
        ),
      ).toBe("Middle note");

      overwriteGetLocale(() => "en");
      expect(m.key()).toBe("Key");
      expect(labelValue(m.key(), "G")).toBe("Key: G");
    } finally {
      overwriteGetLocale(() => storedLocale);
    }
  });

  it("identifies continued sections for accessible names", () => {
    const song = parse(
      [
        '{start_of_verse label="Opening"}',
        "[C]First part",
        "",
        "[G]Second part",
        "",
        "[D]Third part",
        "{end_of_verse}",
      ].join("\n"),
    );
    const songSections = sections(song);

    expect(continuedSectionDetails(songSections[1]!, songSections)).toEqual({
      title: "Opening",
      part: 2,
    });
    expect(continuedSectionDetails(songSections[2]!, songSections)).toEqual({
      title: "Opening",
      part: 3,
    });
    expect(sectionLabel(songSections[1]!, songSections)).toBe("");
  });

  it("preserves the last saved plan and state when disconnected", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    try {
      const current = {
        plan: [
          {
            id: "vision",
            library: "demo",
            path: "be-thou-my-vision.cho",
            commit: "a".repeat(40),
            title: "Be Thou My Vision",
          },
        ],
        state: { entry: "vision", slide: { entry: "vision", section: 0 } },
      };
      saveSessionSnapshot("room", current);

      const disconnected = applySessionMessage(current, {
        type: "disconnected",
      });

      expect(disconnected).toBe(current);
      expect(loadSessionSnapshot("room")).toEqual(current);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("detects plan and live-entry snapshot changes", () => {
    const current = {
      plan: [],
      state: { entry: "one", slide: { entry: "one", section: 0 } },
    };
    expect(
      sessionSnapshotPlanChanged(current, {
        ...current,
        state: { ...current.state, slide: { entry: "one", section: 1 } },
      }),
    ).toBe(false);
    expect(
      sessionSnapshotPlanChanged(current, {
        ...current,
        plan: [{ id: "one" }],
      }),
    ).toBe(true);
    expect(
      sessionSnapshotPlanChanged(current, {
        ...current,
        state: { ...current.state, entry: "two" },
      }),
    ).toBe(true);
  });

  it("uses the shared storage key for a session snapshot", () => {
    expect(sessionSnapshotStorageKey("room")).toBe("musicociel.session.room");
  });

  it("clears one local session view override without discarding others", () => {
    const settings = new Map([["entry", { capo: 4, transpose: 2 }]]);
    clearSessionEntryViewSetting(settings, "entry", "transpose");
    expect(settings.get("entry")).toEqual({ capo: 4 });

    clearSessionEntryViewSetting(settings, "entry", "capo");
    expect(settings.has("entry")).toBe(false);
  });

  it("persists pending plan edits per session", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const edit = {
      baseVersion: 4,
      entries: [
        {
          id: "vision",
          library: "demo",
          path: "be-thou-my-vision.cho",
          commit: "a".repeat(40),
        },
      ],
    };

    savePendingPlanEdit("room", edit, storage);
    expect(loadPendingPlanEdit("room", storage)).toEqual(edit);
    storage.setItem("musicociel.pendingPlan.room", "{");
    expect(loadPendingPlanEdit("room", storage)).toBeUndefined();
    savePendingPlanEdit("room", edit, storage);
    clearSessionSnapshot("room", storage);
    expect(values.size).toBe(0);
  });

  it("keeps a newer pending plan after its prior edit is acknowledged", () => {
    const sent = [{ id: "plan-a", library: "demo", path: "a.cho" }];
    const pending = [{ id: "plan-b", library: "demo", path: "b.cho" }];

    expect(pendingPlanEntriesAfterAcknowledgement(sent, sent, pending)).toEqual(
      pending,
    );
    expect(
      pendingPlanEntriesAfterAcknowledgement(sent, sent, sent),
    ).toBeUndefined();
    expect(
      pendingPlanEntriesAfterAcknowledgement(
        [{ id: "other", library: "demo", path: "other.cho" }],
        sent,
        pending,
      ),
    ).toBeUndefined();
  });

  it("waits for an in-flight plan edit before selecting its queued entry", () => {
    const existing = [
      { id: "existing", library: "demo", path: "existing.cho" },
    ];
    const withAdded = [
      ...existing,
      { id: "added", library: "demo", path: "added.cho" },
    ];
    const nextPending = pendingPlanEntriesAfterAcknowledgement(
      existing,
      existing,
      withAdded,
    );

    expect(nextPending).toEqual(withAdded);
    expect(confirmedPlanEntryId("added", existing)).toBeUndefined();
    expect(confirmedPlanEntryId("added", withAdded)).toBe("added");
  });

  it("clears a revoked session's cached snapshot, version, and view", () => {
    const values = new Map([
      ["musicociel.session.room", "{}"],
      ["musicociel.sessionVersion.room", "4"],
      ["musicociel.viewed.room", "entry"],
      ["musicociel.pendingPlan.room", "{}"],
    ]);

    clearSessionSnapshot("room", {
      removeItem: (key) => values.delete(key),
    });

    expect(values.size).toBe(0);
  });

  it("treats access-denied joins as terminal and avoids stale plan fallback", async () => {
    const { currentSessionPlanFallback, isTerminalError } =
      await import("../src/client/lib/current-session.js");
    const cachedPlan = {
      plan: [{ id: "cached", library: "e2e", path: "old.cho", commit: "abc" }],
      liveEntryId: "cached",
    };

    expect(isTerminalError({ type: "error", code: "access_denied" })).toBe(
      true,
    );
    expect(currentSessionPlanFallback(undefined, "room", cachedPlan)).toBe(
      undefined,
    );
    expect(currentSessionPlanFallback("room", "room", cachedPlan)).toEqual(
      cachedPlan,
    );
  });

  it("clears the current song and projector content when a session is empty", () => {
    const current = {
      plan: [
        {
          id: "entry",
          library: "demo",
          path: "song.cho",
          commit: "a".repeat(40),
        },
      ],
      state: { entry: "entry", slide: { entry: "entry", section: 0 } },
    };

    for (const message of [{ type: "plan", plan: [] }, { type: "ended" }]) {
      const cleared = applySessionMessage(current, message);
      expect(cleared).toEqual({ plan: [], state: null });
      expect(
        sessionSongContent(cleared.plan.length > 0, "song", "stale lyrics"),
      ).toEqual({ song: undefined, text: "" });
    }
  });

  it("keeps the live entry when its viewed slide entry leaves the plan", () => {
    const liveEntry = {
      id: "live",
      library: "demo",
      path: "live.cho",
      commit: "a".repeat(40),
    };
    const slideEntry = {
      id: "viewed",
      library: "demo",
      path: "viewed.cho",
      commit: "b".repeat(40),
    };
    const current = {
      plan: [liveEntry, slideEntry],
      state: {
        entry: liveEntry.id,
        slide: { entry: slideEntry.id, section: 2 },
        maxSlideLines: 3,
      },
    };

    expect(
      applySessionMessage(current, {
        type: "plan",
        plan: [liveEntry],
      }),
    ).toEqual({
      plan: [liveEntry],
      state: { entry: liveEntry.id, maxSlideLines: 3 },
    });
  });

  it("keeps the slide line limit when the live entry leaves the plan", () => {
    const entry = {
      id: "live",
      library: "demo",
      path: "live.cho",
      commit: "a".repeat(40),
    };
    const current = {
      plan: [entry],
      state: {
        entry: entry.id,
        slide: { entry: entry.id, section: 7 },
        maxSlideLines: 8,
      },
    };

    expect(
      applySessionMessage(current, {
        type: "plan",
        plan: [],
      }),
    ).toEqual({
      plan: [],
      state: { maxSlideLines: 8 },
    });
  });

  it("treats missing and ended rooms as ended only during rejoin", () => {
    expect(isEndedJoinError({ type: "error", code: "not_found" }, true)).toBe(
      true,
    );
    expect(isEndedJoinError({ type: "error", code: "ended" }, true)).toBe(true);
    expect(isEndedJoinError({ type: "error", code: "forbidden" }, true)).toBe(
      false,
    );
    expect(isEndedJoinError({ type: "error", code: "not_found" }, false)).toBe(
      false,
    );
  });

  it("clears session access on explicit denial while joining", () => {
    expect(
      isRevokedJoinError({ type: "error", code: "access_denied" }, true),
    ).toBe(true);
    expect(
      isRevokedJoinError({ type: "error", code: "access_denied" }, false),
    ).toBe(true);
    expect(isRevokedJoinError({ type: "error", code: "forbidden" }, true)).toBe(
      true,
    );
    expect(
      isRevokedJoinError({ type: "error", code: "unavailable" }, true),
    ).toBe(false);
  });

  it("uses the song file name when a session entry has no title", () => {
    expect(sessionEntryTitle({ path: "songs/amazing-grace.cho" })).toBe(
      "amazing-grace.cho",
    );
    expect(
      sessionEntryTitle({
        path: "songs/amazing-grace.cho",
        title: "Amazing Grace",
      }),
    ).toBe("Amazing Grace");
  });

  it("uses only explicit key overrides in session plan metadata", () => {
    const base = {
      id: "entry",
      library: "demo",
      path: "songs/song.cho",
      commit: "a".repeat(40),
    };
    const entry = sessionPlanEntryFromSource(
      base,
      "{title: Amazing Grace}\n{key: G}\n",
    );
    expect(entry).toMatchObject({ title: "Amazing Grace" });
    expect(entry.key).toBeUndefined();
    expect(
      sessionPlanEntryFromSource(base, "{title: Amazing Grace}\n{key: G}\n", {
        title: "Setlist title",
        key: "A",
      }),
    ).toMatchObject({ title: "Setlist title", key: "A" });
    expect(
      sessionPlanEntryFromSource(base, "{title: Amazing Grace}\n{key: G}\n", {
        title: "song.cho",
      }),
    ).toMatchObject({ title: "Amazing Grace" });
    expect(sessionSongKey(entry, metadata(parse("{key: D}\n")).key)).toBe("D");
  });

  it("keeps malformed OpenSong setlist entries with the shared filename title", () => {
    const entry = sessionPlanEntryFromSource(
      {
        id: "entry",
        library: "demo",
        path: "songs/broken_song.opensong",
        commit: "a".repeat(40),
      },
      "<song><lyrics>unfinished",
    );

    expect(entry.title).toBe("broken song");
  });

  it("loads added session entries from the current library head", async () => {
    const currentHead = "b".repeat(40);
    const loadSource = vi.fn(async () => "{title: Current song}\n");
    const entry = await sessionPlanEntryFromCurrentHead(
      { id: "entry", library: "demo", path: "song.cho" },
      async () => currentHead,
      loadSource,
    );

    expect(loadSource).toHaveBeenCalledWith("demo", "song.cho", currentHead);
    expect(entry.commit).toBe(currentHead);
  });

  it("recomputes per-entry defaults while retaining explicit choices", () => {
    const settings = new Map();
    const defaults = { capo: 0, transpose: 0 };
    expect(sessionEntryViewSettings(settings, "one", defaults)).toEqual(
      defaults,
    );
    rememberSessionEntryViewSettings(settings, "one", { transpose: 2 });
    expect(sessionEntryViewSettings(settings, "one", defaults)).toEqual({
      capo: 0,
      transpose: 2,
    });
    expect(
      sessionEntryViewSettings(settings, "one", { capo: 4, transpose: 1 }),
    ).toEqual({ capo: 4, transpose: 2 });
    rememberSessionEntryViewSettings(settings, "one", { capo: 3 });
    expect(
      sessionEntryViewSettings(settings, "one", { capo: 5, transpose: 6 }),
    ).toEqual({ capo: 3, transpose: 2 });
    expect(sessionEntryViewSettings(settings, "two", defaults)).toEqual(
      defaults,
    );
  });

  it("invalidates per-entry defaults when its source or capo changes", () => {
    const original = sessionEntryViewSettingsKey("one", "library\0song\0a", 0);
    expect(sessionEntryViewSettingsKey("one", "library\0song\0a", 0)).toBe(
      original,
    );
    expect(sessionEntryViewSettingsKey("one", "library\0song\0b", 0)).not.toBe(
      original,
    );
    expect(sessionEntryViewSettingsKey("one", "library\0song\0a", 2)).not.toBe(
      original,
    );
    expect(sessionEntryViewSettingsKey("two", "library\0song\0a", 0)).not.toBe(
      original,
    );
  });

  it("edits setlist entries while preserving the YAML structure", () => {
    const source = [
      "format: musicociel/1",
      "type: setlist",
      "title: Songs",
      "entries: []",
      "",
    ].join("\n");
    const added = appendSong(source, {
      extends: "first.cho",
      title: "First",
    });
    const entry = parseSetlist(added).entries[0]!;
    const updated = editSong(added, entry.id, { capo: 2, comment: "Intro" });
    const moved = appendSong(updated, {
      id: "second",
      extends: "second.cho",
    });
    const reordered = reorderSong(moved, entry.id, 1);
    const parsed = parseSetlist(reordered);
    expect(parsed.entries[1]).toMatchObject({
      id: entry.id,
      capo: 2,
      comment: "Intro",
    });
    expect(parseSetlist(deleteSong(reordered, "second")).entries).toHaveLength(
      1,
    );
    expect(referenceForSong("sets/service.musicociel", "songs/first.cho")).toBe(
      "../songs/first.cho",
    );
    expect(
      resolveReference("sets/service.musicociel", "../songs/first.cho"),
    ).toBe("songs/first.cho");
  });

  it("normalizes setlist paths and rejects traversal above the library root", () => {
    expect(normalizeSetlistPath("./sets//./service.musicociel")).toBe(
      "sets/service.musicociel",
    );
    expect(
      referenceForSong("./sets//service.musicociel", "./songs//first.cho"),
    ).toBe("../songs/first.cho");
    expect(() => normalizeSetlistPath("../service.musicociel")).toThrow(
      InvalidSetlistPathError,
    );
    expect(() =>
      referenceForSong("service.musicociel", "../songs/first.cho"),
    ).toThrow(InvalidSetlistPathError);
  });

  it("creates unique setlist paths and rebases their song references", () => {
    expect(
      newSetlistPath(
        ["setlists/2026-03-10-1.musicociel"],
        new Date("2026-03-10T12:00:00Z"),
      ),
    ).toBe("setlists/2026-03-10-2.musicociel");

    const source = appendSong(
      [
        "format: musicociel/1",
        "type: setlist",
        "title: Songs",
        "entries: []",
        "",
      ].join("\n"),
      { id: "song", extends: "../songs/song.cho" },
    );
    const newPath = "choir/sets/week.musicociel";
    const relocated = relocateSetlistReferences(
      source,
      "setlists/week.musicociel",
      newPath,
    );
    const reference = parseSetlist(relocated).entries[0]!.extends;
    expect(reference).toBe("../../songs/song.cho");
    expect(resolveReference(newPath, reference)).toBe("songs/song.cho");
  });

  it("keeps added song references based on the last valid path while blank", () => {
    const source = [
      "format: musicociel/1",
      "type: setlist",
      "title: Songs",
      "entries: []",
      "",
    ].join("\n");
    const referenceBase = "setlists/week.musicociel";
    const first = appendSong(source, {
      id: "first",
      extends: referenceForSong(referenceBase, "songs/first.cho"),
    });
    const second = appendSong(first, {
      id: "second",
      extends: referenceForSong(referenceBase, "songs/second.cho"),
    });
    const nextPath = "choir/sets/week.musicociel";
    const relocated = relocateSetlistReferences(
      second,
      referenceBase,
      nextPath,
    );
    const references = parseSetlist(relocated).entries.map((entry) =>
      resolveReference(nextPath, entry.extends),
    );

    expect(references).toEqual(["songs/first.cho", "songs/second.cho"]);
  });

  it("rebases setlist references when a capo validation error is present", () => {
    const source = appendSong(
      [
        "format: musicociel/1",
        "type: setlist",
        "title: Songs",
        "entries: []",
        "",
      ].join("\n"),
      { id: "song", extends: "../songs/song.cho", capo: 12 },
    );
    expect(() => parseSetlistDraft(source)).toThrow(InvalidSetlistCapoError);

    const nextPath = "choir/sets/week.musicociel";
    const relocated = relocateSetlistReferences(
      source,
      "setlists/week.musicociel",
      nextPath,
    );

    expect(
      parseYaml<{ entries: { extends: string; capo: number }[] }>(relocated)
        .entries[0],
    ).toMatchObject({
      extends: "../../songs/song.cho",
      capo: 12,
    });
  });

  it("validates setlist YAML and capo range before saving or starting", () => {
    const source = [
      "format: musicociel/1",
      "type: setlist",
      "title: Songs",
      "entries:",
      "  - id: song",
      "    extends: songs/song.cho",
      "    capo: -3",
      "",
    ].join("\n");
    expect(parseSetlistDraft(source).entries[0]?.capo).toBe(-3);
    expect(
      parseSetlistDraft(source.replace("capo: -3", "capo: 11")).entries[0]
        ?.capo,
    ).toBe(11);
    expect(() =>
      parseSetlistDraft(source.replace("capo: -3", "capo: -12")),
    ).toThrow(InvalidSetlistCapoError);
    expect(() =>
      parseSetlistDraft(source.replace("capo: -3", "capo: 12")),
    ).toThrow(InvalidSetlistCapoError);
    expect(() =>
      parseSetlistDraft(source.replace("capo: -3", "capo: 1.5")),
    ).toThrow();
    expect(() => parseSetlistDraft("entries: [")).toThrow();
    const startState = {
      creating: false,
      dirty: false,
      parseError: "",
      loading: false,
      loadError: "",
    };
    expect(canStartSetlistSession(startState)).toBe(true);
    expect(canStartSetlistSession({ ...startState, creating: true })).toBe(
      false,
    );
    expect(canStartSetlistSession({ ...startState, dirty: true })).toBe(false);
    expect(
      canStartSetlistSession({ ...startState, parseError: "parse error" }),
    ).toBe(false);
    expect(canStartSetlistSession({ ...startState, loading: true })).toBe(
      false,
    );
    expect(
      canStartSetlistSession({ ...startState, loadError: "load error" }),
    ).toBe(false);
  });

  it("preloads pinned songs once and retains state when disconnected", async () => {
    expect(completedSessionPlanPreloadKey("plan", [])).toBe("plan");
    expect(
      completedSessionPlanPreloadKey("plan", ["library/missing.cho"]),
    ).toBeUndefined();
    const store = new IndexedDbPublicationStore(
      "session",
      `musicociel-session-${Date.now()}`,
    );
    const plan = [
      {
        id: "entry",
        library: "session",
        path: "song.cho",
        commit: "a".repeat(40),
        title: "Song",
      },
    ];
    let fetches = 0;
    const fetcher: typeof fetch = async () => {
      fetches++;
      return new Response("lyrics");
    };
    const first = await preloadSessionPlan(plan, () => store, fetcher);
    expect(first).toMatchObject({ completed: 1, total: 1, missing: [] });
    const second = await preloadSessionPlan(
      plan,
      () => store,
      async () => {
        throw new Error("offline");
      },
    );
    expect(second.completed).toBe(1);
    expect(fetches).toBe(1);
    const offline = await preloadSessionPlan(
      [
        ...plan,
        {
          ...plan[0]!,
          id: "missing",
          path: "missing.cho",
        },
      ],
      () => store,
      async () => {
        throw new Error("offline");
      },
    );
    expect(offline).toMatchObject({
      completed: 1,
      total: 2,
      missing: ["session/missing.cho"],
    });
    expect(completedSessionPlanPreloadKey("retry", offline.missing)).toBe(
      undefined,
    );
    const retried = await preloadSessionPlan(
      [
        ...plan,
        {
          ...plan[0]!,
          id: "missing",
          path: "missing.cho",
        },
      ],
      () => store,
      async () => new Response("retried lyrics"),
    );
    expect(retried).toMatchObject({
      completed: 2,
      total: 2,
      missing: [],
    });
    expect(completedSessionPlanPreloadKey("retry", retried.missing)).toBe(
      "retry",
    );

    const rejectingStore = {
      getSnapshot: async () => undefined,
      putSnapshot: async () => {
        throw new Error("quota");
      },
    } as unknown as IndexedDbPublicationStore;
    const cachedDespiteFailure = await preloadSessionPlan(
      plan,
      () => rejectingStore,
      async () => new Response("downloaded lyrics"),
    );
    expect(cachedDespiteFailure).toMatchObject({
      completed: 1,
      total: 1,
      missing: [],
    });

    const current = {
      plan,
      state: { entry: "entry", slide: { entry: "entry", section: 0 } },
    };
    expect(
      applySessionMessage(current, {
        type: "state",
        state: { entry: "entry", slide: { entry: "entry", section: 2 } },
      }).state?.slide?.section,
    ).toBe(2);
    await store.close();
  });
});

it("detects keyboard modifiers that should preserve browser shortcuts", () => {
  expect(
    hasKeyboardModifiers({ altKey: true, ctrlKey: false, metaKey: false }),
  ).toBe(true);
  expect(
    hasKeyboardModifiers({ altKey: false, ctrlKey: true, metaKey: false }),
  ).toBe(true);
  expect(
    hasKeyboardModifiers({ altKey: false, ctrlKey: false, metaKey: true }),
  ).toBe(true);
  expect(
    hasKeyboardModifiers({ altKey: false, ctrlKey: false, metaKey: false }),
  ).toBe(false);
});

it("maps Shift+Space backward and Space forward", () => {
  expect(pageDirectionFromKeyboardEvent({ key: " ", shiftKey: false })).toBe(1);
  expect(pageDirectionFromKeyboardEvent({ key: " ", shiftKey: true })).toBe(-1);
  expect(
    pageDirectionFromKeyboardEvent({ key: "ArrowUp", shiftKey: false }, true),
  ).toBe(-1);
});
