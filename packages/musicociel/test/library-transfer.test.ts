import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { IndexedDbPublicationStore } from "../src/client/lib/storage.js";
import {
  copyFileToLibrary,
  extractDeepReferencedPaths,
  extractSetlistReferencedPaths,
  importFilesIntoLibrary,
  readLibraryFileBytes,
} from "../src/client/lib/library-transfer.js";
import {
  BROWSER_LOCAL_LIBRARY_ID,
  OPENED_FILES_LIBRARY_ID,
  localRepositories,
} from "../src/client/lib/local-repositories.js";

describe("library-transfer", () => {
  it("extracts and resolves relative song references from a setlist", () => {
    const setlistText = [
      "format: musicociel/1",
      "type: setlist",
      "title: Sunday Service",
      "entries:",
      "  - id: a",
      "    extends: ../songs/grace.cho",
      "  - id: b",
      "    extends: ./opening.cho",
      "  - id: c",
      "    extends: ../songs/grace.cho",
    ].join("\n");

    expect(
      extractSetlistReferencedPaths("setlists/sunday.musicociel", setlistText),
    ).toEqual(["songs/grace.cho", "setlists/opening.cho"]);
  });

  it("copies files between local repositories with overwrite protection", async () => {
    await localRepositories.init();
    const browserLib = localRepositories.getBrowserLibrary();
    await browserLib.clear();
    localRepositories.clearOpenedFiles();

    const opened = await localRepositories.openFilesFromInput([
      new File(["{title: Local Copy}\n\nLyrics\n"], "copy-me.cho"),
    ]);
    expect(opened[0]).toEqual({
      library: OPENED_FILES_LIBRARY_ID,
      path: "copy-me.cho",
    });

    const first = await copyFileToLibrary({
      sourceLibrary: OPENED_FILES_LIBRARY_ID,
      sourcePath: "copy-me.cho",
      targetLibrary: BROWSER_LOCAL_LIBRARY_ID,
      targetPath: "songs/copy-me.cho",
      overwrite: false,
    });
    expect(first.status).toBe("copied");
    expect(await browserLib.readText("songs/copy-me.cho")).toContain(
      "{title: Local Copy}",
    );

    const second = await copyFileToLibrary({
      sourceLibrary: OPENED_FILES_LIBRARY_ID,
      sourcePath: "copy-me.cho",
      targetLibrary: BROWSER_LOCAL_LIBRARY_ID,
      targetPath: "songs/copy-me.cho",
      overwrite: false,
    });
    expect(second.status).toBe("exists");

    const third = await copyFileToLibrary({
      sourceLibrary: OPENED_FILES_LIBRARY_ID,
      sourcePath: "copy-me.cho",
      targetLibrary: BROWSER_LOCAL_LIBRARY_ID,
      targetPath: "songs/copy-me.cho",
      overwrite: true,
    });
    expect(third.status).toBe("copied");
  });

  it("copies setlist together with referenced local files when requested", async () => {
    await localRepositories.init();
    const browserLib = localRepositories.getBrowserLibrary();
    await browserLib.clear();

    const folder = await localRepositories.openFolderSnapshot([
      {
        name: "grace.cho",
        webkitRelativePath: "Folder/songs/grace.cho",
        arrayBuffer: async () =>
          new TextEncoder().encode("{title: Grace}\n\n[G]Amazing\n").buffer,
      },
      {
        name: "sunday.musicociel",
        webkitRelativePath: "Folder/setlists/sunday.musicociel",
        arrayBuffer: async () =>
          new TextEncoder().encode(
            "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries:\n  - id: e1\n    extends: ../songs/grace.cho\n",
          ).buffer,
      },
    ]);
    expect(folder).toBeDefined();

    const result = await copyFileToLibrary({
      sourceLibrary: folder!.id,
      sourcePath: "setlists/sunday.musicociel",
      targetLibrary: BROWSER_LOCAL_LIBRARY_ID,
      targetPath: "setlists/sunday.musicociel",
      includeReferences: true,
    });
    expect(result).toEqual({ status: "copied", copiedReferences: 1 });
    expect(await browserLib.exists("setlists/sunday.musicociel")).toBe(true);
    expect(await browserLib.exists("songs/grace.cho")).toBe(true);

    await localRepositories.unmountFolder(folder!.id);
  });

  it("imports local files into a writable local library", async () => {
    await localRepositories.init();
    const browserLib = localRepositories.getBrowserLibrary();
    await browserLib.clear();

    const result = await importFilesIntoLibrary(BROWSER_LOCAL_LIBRARY_ID, [
      new File(["{title: Imported 1}\n\nOne\n"], "imp1.cho"),
      new File(["{title: Imported 2}\n\nTwo\n"], "imp2.cho"),
    ]);
    expect(result).toEqual({ imported: 2, failed: 0 });
    expect(await browserLib.exists("imp1.cho")).toBe(true);
    expect(await browserLib.exists("imp2.cho")).toBe(true);
  });

  it("refuses offline cache fallback when server denies access (401/403)", async () => {
    const store = new IndexedDbPublicationStore("private-lib");
    await store.put(
      "secret.cho",
      new TextEncoder().encode("{title: Secret}\n"),
      "abc",
    );
    await store.close();

    const deniedFetch = (async () =>
      new Response("Forbidden", { status: 403 })) as typeof fetch;

    await expect(
      readLibraryFileBytes("private-lib", "secret.cho", deniedFetch),
    ).rejects.toThrow(/Access denied \(403\)/);
  });
});

describe("extractDeepReferencedPaths", () => {
  const files: Record<string, string> = {
    "setlists/sunday.musicociel": [
      "format: musicociel/1",
      "type: setlist",
      "title: Sunday",
      "entries:",
      "  - id: a",
      "    extends: ../songs/gospel.musicociel",
      "  - id: b",
      "    extends: lib://other/external.cho",
      "",
    ].join("\n"),
    "songs/gospel.musicociel":
      "format: musicociel/1\nextends: base.musicociel\n",
    "songs/base.musicociel": [
      "format: musicociel/1",
      "extends: grace.cho",
      "tracks:",
      "  - id: t1",
      "    name: Piano",
      "    file: audio/piano.opus",
      "",
    ].join("\n"),
    "songs/grace.cho": "{title: Grace}\nLyrics\n",
    "songs/audio/piano.opus": "audio-bytes",
  };
  const read = async (_library: string, path: string) => {
    const text = files[path];
    if (text === undefined) throw new Error(`File not found: ${path}`);
    return text;
  };

  it("expands arrangement chains, leaf songs and track files transitively", async () => {
    const refs = await extractDeepReferencedPaths(
      "lib",
      "setlists/sunday.musicociel",
      files["setlists/sunday.musicociel"]!,
      read,
    );
    expect(refs.sort()).toEqual([
      "songs/audio/piano.opus",
      "songs/base.musicociel",
      "songs/gospel.musicociel",
      "songs/grace.cho",
    ]);
  });

  it("expands a directly copied arrangement without external vendoring", async () => {
    const refs = await extractDeepReferencedPaths(
      "lib",
      "songs/gospel.musicociel",
      files["songs/gospel.musicociel"]!,
      read,
    );
    expect(refs.sort()).toEqual([
      "songs/audio/piano.opus",
      "songs/base.musicociel",
      "songs/grace.cho",
    ]);
  });
});
