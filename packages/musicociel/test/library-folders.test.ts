import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGitAdminStore } from "../src/server/admin-store.js";
import {
  archiveLibraryFolder,
  markLibraryFolder,
  restoreLibraryFolders,
} from "../src/server/library-folders.js";
import { startServer } from "../src/server/start.js";

const library = (id: string, name = "songs") => ({
  id,
  name,
});

describe("Library folders", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeDataDir(): Promise<string> {
    const dir = await realpath(
      await mkdtemp(join(tmpdir(), "musicociel-folders-")),
    );
    tempDirs.push(dir);
    return dir;
  }

  async function addFolder(dataDir: string, name: string, id?: string) {
    const folder = join(dataDir, "libraries", name);
    await mkdir(join(folder, ".git"), { recursive: true });
    await writeFile(join(folder, "song.cho"), name);
    if (id) await markLibraryFolder(folder, id);
    await mkdir(join(dataDir, "lfs", name), { recursive: true });
  }

  const list = async (dataDir: string, folder: string) =>
    (await readdir(join(dataDir, folder)).catch(() => [])).sort();

  it("moves a misplaced folder to its stable id, then leaves it there across renames", async () => {
    const dataDir = await makeDataDir();
    await addFolder(dataDir, "songs", "lib-old");
    await restoreLibraryFolders(dataDir, [
      library("lib-new"),
      library("lib-old", "songs-booth"),
    ]);
    expect(await list(dataDir, "libraries")).toEqual(["lib-old"]);
    expect(await list(dataDir, "lfs")).toEqual(["lib-old"]);

    await restoreLibraryFolders(dataDir, [
      library("lib-old", "renamed display name"),
    ]);
    expect(await list(dataDir, "libraries")).toEqual(["lib-old"]);
    expect(await list(dataDir, "lfs")).toEqual(["lib-old"]);
    expect(await list(dataDir, "libraries-removed")).toEqual([]);
  });

  it("archives the LFS files of a replaced library, but not those of --lib", async () => {
    const dataDir = await makeDataDir();
    await addFolder(dataDir, "Songs", "lib-old"); // The same folder on some systems.
    await addFolder(dataDir, "lib-cli", "lib-cli");
    await restoreLibraryFolders(dataDir, [library("lib-new", "songs")], {
      isCliLibrary: (name) => name === "lib-cli",
      wasRemoved: async (name) => name === "Songs",
    });
    expect(await list(dataDir, "libraries")).toEqual(["lib-cli"]);
    expect(await list(dataDir, "lfs")).toEqual(["lib-cli"]);
    expect(await list(dataDir, "libraries-removed")).toEqual([
      expect.stringMatching(/^Songs-\d+$/u),
      expect.stringMatching(/^Songs-\d+\.lfs$/u),
    ]);
  });

  it("keeps the LFS files of an archived library", async () => {
    const dataDir = await makeDataDir();
    await addFolder(dataDir, "songs", "lib-old");
    await writeFile(join(dataDir, "lfs", "songs", "audio"), "sound");
    await archiveLibraryFolder(dataDir, "songs");
    expect(await list(dataDir, "lfs")).toEqual([]);
    const [folder, lfs] = await list(dataDir, "libraries-removed");
    expect(lfs).toBe(`${folder!}.lfs`);
    expect(await list(dataDir, `libraries-removed/${lfs!}`)).toEqual(["audio"]);
  });

  it("leaves unmarked folders and names that no library uses", async () => {
    const dataDir = await makeDataDir();
    await addFolder(dataDir, "songs");
    await addFolder(dataDir, "unused", "lib-unused");
    await restoreLibraryFolders(dataDir, [library("lib-new")]);
    expect(await list(dataDir, "libraries")).toEqual(["songs", "unused"]);
  });

  it("finishes an interrupted removal at the next start", async () => {
    const dataDir = await makeDataDir();
    const store = await createGitAdminStore(dataDir);
    const path = "libraries/lib-songs.json";
    const content = JSON.stringify(library("lib-songs"));
    await store.commit([{ path, content }], "Add library");
    expect(await store.wasDeleted(path)).toBe(false);
    await store.commit([{ path, content: null }], "Remove library");
    await addFolder(dataDir, "lib-songs", "lib-songs");
    await addFolder(dataDir, "unknown", "unknown");
    const server = await startServer({ dataDir, port: 0, host: "127.0.0.1" });
    await server.close();
    expect(await list(dataDir, "libraries")).toEqual(["unknown"]);
    expect(await list(dataDir, "lfs")).toEqual(["unknown"]);
    expect(await list(dataDir, "libraries-removed")).toEqual([
      expect.stringMatching(/^lib-songs-\d+$/u),
      expect.stringMatching(/^lib-songs-\d+\.lfs$/u),
    ]);
  });

  it("moves nothing when the libraries folder links outside the data directory", async () => {
    const dataDir = await makeDataDir();
    const outside = await makeDataDir();
    await addFolder(outside, "songs", "lib-old");
    await symlink(join(outside, "libraries"), join(dataDir, "libraries"));
    await restoreLibraryFolders(dataDir, [library("lib-new")]);
    expect(await list(outside, "libraries")).toEqual(["songs"]);
  });

  it("does not serve the songs of a removed library after a restart", async () => {
    const dataDir = await makeDataDir();
    const path = "libraries/lib-songs.json";
    const setLibrary = async (content: string | null) => {
      const store = await createGitAdminStore(dataDir);
      await store.commit([{ path, content }], "Set library");
    };
    const options = { dataDir, port: 0, host: "127.0.0.1" };

    await setLibrary(JSON.stringify(library("lib-songs")));
    let server = await startServer(options);
    try {
      await server.libraries
        .get("lib-songs")!
        .commitChanges([{ path: "old.cho", content: "{title: Old}\n" }], {
          message: "Add",
          author: { name: "A", email: "a@test" },
        });
      await server.close();
      server = await startServer(options);
      expect(await list(dataDir, "libraries/lib-songs")).toContain("old.cho");
      await server.close();

      await setLibrary(null);
      server = await startServer(options);
      expect(await list(dataDir, "libraries")).not.toContain("lib-songs");
      const [archived] = await list(dataDir, "libraries-removed");
      expect(
        await readFile(
          join(dataDir, "libraries-removed", archived!, "old.cho"),
          "utf8",
        ),
      ).toContain("Old");
    } finally {
      await server.close();
    }
  });
});
