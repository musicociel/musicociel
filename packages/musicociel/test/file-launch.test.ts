import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { FsFileHandle } from "@musicociel/repository";
import {
  classifyLaunchedFile,
  handleLaunchedFiles,
  installLaunchQueueConsumer,
  type LaunchNavigationTarget,
  type LaunchParamsLike,
} from "../src/client/lib/file-launch.js";
import {
  LocalRepositoryManager,
  OPENED_FILES_LIBRARY_ID,
} from "../src/client/lib/local-repositories.js";

function makeFakeFileHandle(name: string, content: string): FsFileHandle {
  const bytes = new TextEncoder().encode(content);
  return {
    kind: "file",
    name,
    async getFile() {
      return {
        name,
        size: bytes.byteLength,
        lastModified: 1_700_000_000_000,
        async arrayBuffer() {
          return bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          );
        },
      };
    },
    async createWritable() {
      return {
        async write() {},
        async close() {},
      };
    },
  };
}

describe("PWA file launch helpers", () => {
  it("classifies ChordPro, OpenSong, setlist, and arrangement .musicociel files", () => {
    expect(
      classifyLaunchedFile("grace.cho", "{title: Grace}\n[G]Line"),
    ).toEqual({ kind: "song" });
    expect(
      classifyLaunchedFile(
        "hymn.opensong",
        "<song><title>Hymn</title><lyrics>[V1]\n Line</lyrics></song>",
      ),
    ).toEqual({ kind: "song" });
    expect(
      classifyLaunchedFile(
        "sunday.musicociel",
        "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries:\n  - extends: grace.cho\n",
      ),
    ).toEqual({ kind: "setlist" });
    expect(
      classifyLaunchedFile(
        "song.musicociel",
        "format: musicociel/1\nleadsheet: song.cho\ntracks:\n  - id: drums\n    name: Drums\n    file: audio/drums.opus\n",
      ),
    ).toEqual({
      kind: "arrangement",
      leadsheet: "song.cho",
      trackPaths: ["audio/drums.opus"],
    });
    expect(
      classifyLaunchedFile(
        "draft.musicociel",
        "format: musicociel/1\ntype: arrangement\nleadsheet: ./song.cho\ntracks:\n  - file: ./drums.wav\n  - path: ./bass.wav\n",
      ),
    ).toEqual({
      kind: "arrangement",
      leadsheet: "./song.cho",
      trackPaths: ["./drums.wav", "./bass.wav"],
    });
  });

  it("opens launched handles and dispatches through launchQueue", async () => {
    const manager = new LocalRepositoryManager({
      dbName: `launch-test-${Math.random().toString(36).slice(2)}`,
      handleDbName: `launch-handles-${Math.random().toString(36).slice(2)}`,
    });
    const setlistHandle = makeFakeFileHandle(
      "sunday.musicociel",
      "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries:\n  - extends: grace.cho\n",
    );
    const direct = await handleLaunchedFiles([setlistHandle], manager);
    expect(direct).toEqual({
      library: OPENED_FILES_LIBRARY_ID,
      path: "sunday.musicociel",
      classification: { kind: "setlist" },
      openedInMountedFolder: false,
    });

    let registeredConsumer:
      ((params: LaunchParamsLike) => void | Promise<void>) | undefined;
    const received: LaunchNavigationTarget[] = [];
    const installed = installLaunchQueueConsumer(
      (target) => {
        received.push(target);
      },
      {
        manager,
        launchQueue: {
          setConsumer(consumer) {
            registeredConsumer = consumer;
          },
        },
      },
    );
    expect(installed).toBe(true);
    await registeredConsumer?.({
      files: [makeFakeFileHandle("launched.cho", "{title: Launched}\n[C]Hi\n")],
    });
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      library: OPENED_FILES_LIBRARY_ID,
      path: "launched.cho",
      classification: { kind: "song" },
      openedInMountedFolder: false,
    });
  });
});

it("installLaunchQueueConsumer reports files the browser refuses to read", async () => {
  let consumer:
    ((params: LaunchParamsLike) => void | Promise<void>) | undefined;
  const errors: unknown[] = [];
  const failure = new Error("SecurityError");
  installLaunchQueueConsumer(() => {}, {
    isEnabled: () => {
      throw failure;
    },
    onError: (error) => errors.push(error),
    launchQueue: {
      setConsumer(value) {
        consumer = value;
      },
    },
  });
  await consumer!({ files: [makeFakeFileHandle("a.cho", "")] });
  expect(errors).toEqual([failure]);
});
