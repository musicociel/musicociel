import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type PlaybackController =
  typeof import("../src/client/lib/playback-controller.svelte.js");

let controller: PlaybackController;

function emptyLoader() {
  return async () => ({});
}

beforeAll(async () => {
  // The production module is compiled as a Svelte state module in the app. In
  // these logic-only unit tests a shallow state wrapper is sufficient.
  vi.stubGlobal("$state", <T>(value: T) => value);
  controller = await import("../src/client/lib/playback-controller.svelte.js");
});

beforeEach(() => {
  controller.stopGlobalPlayback();
});

describe("playback queue ownership", () => {
  it("does not replace unrelated active playback when a page merely opens", async () => {
    expect(
      await controller.startSongPlayback({
        library: "local",
        path: "first.cho",
        title: "First",
        returnHref: "#/first",
        load: emptyLoader(),
      }),
    ).toBe("started");

    expect(
      await controller.startSongPlayback({
        library: "local",
        path: "second.cho",
        title: "Second",
        returnHref: "#/second",
        load: emptyLoader(),
      }),
    ).toBe("blocked");
    expect(controller.playbackState.item?.title).toBe("First");
  });

  it("reattaches to the same standalone song without loading it again", async () => {
    let loads = 0;
    const load = async () => {
      loads += 1;
      return {};
    };
    const options = {
      library: "local",
      path: "song.cho",
      title: "Song",
      returnHref: "#/song",
      load,
    };
    expect(await controller.startSongPlayback(options)).toBe("started");
    expect(await controller.startSongPlayback(options)).toBe("attached");
    expect(loads).toBe(1);
  });

  it("reloads a failed standalone arrangement when explicitly retried", async () => {
    let attempts = 0;
    const options = {
      library: "local",
      path: "retry.cho",
      title: "Retry",
      returnHref: "#/retry",
      load: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("unavailable");
        return { data: "loaded" };
      },
    };
    expect(await controller.startSongPlayback(options)).toBe("failed");
    expect(controller.playbackState.item?.title).toBe("Retry");

    expect(
      await controller.startSongPlayback({
        ...options,
        force: true,
        reload: true,
      }),
    ).toBe("started");
    expect(attempts).toBe(2);
    expect(controller.playbackState.entryData).toBe("loaded");
  });

  it("ignores a stale arrangement load after explicit replacement", async () => {
    let resolveFirst: (() => void) | undefined;
    const firstLoaded = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const firstStart = controller.startSongPlayback({
      library: "local",
      path: "first.cho",
      title: "First",
      returnHref: "#/first",
      load: async ({ signal }) => {
        await firstLoaded;
        if (signal.aborted) throw new Error("aborted");
        return { data: "first" };
      },
    });
    const secondStart = controller.startSongPlayback({
      library: "local",
      path: "second.cho",
      title: "Second",
      returnHref: "#/second",
      force: true,
      load: async () => ({ data: "second" }),
    });

    expect(await secondStart).toBe("started");
    resolveFirst?.();
    expect(await firstStart).toBe("failed");
    expect(controller.playbackState.item?.title).toBe("Second");
    expect(controller.playbackState.entryData).toBe("second");
  });
});
