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

const OLD = "2026-01-01T00:00:00.000Z";
const NEW = "2026-02-02T00:00:00.000Z";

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

  async function addFolder(dataDir: string, name: string, createdAt?: string) {
    const folder = join(dataDir, "libraries", name);
    await mkdir(join(folder, ".git"), { recursive: true });
    await writeFile(join(folder, "song.cho"), name);
    if (createdAt) await markLibraryFolder(folder, createdAt);
    await mkdir(join(dataDir, "lfs", name), { recursive: true });
  }

  const list = async (dataDir: string, folder: string) =>
    (await readdir(join(dataDir, folder)).catch(() => [])).sort();

  it("moves a folder to the new name of its library", async () => {
    const dataDir = await makeDataDir();
    await addFolder(dataDir, "songs", OLD);
    await restoreLibraryFolders(dataDir, [
      { name: "songs", createdAt: NEW },
      { name: "songs-booth", createdAt: OLD },
    ]);
    expect(await list(dataDir, "libraries")).toEqual(["songs-booth"]);
    expect(await list(dataDir, "lfs")).toEqual(["songs-booth"]);
    expect(await list(dataDir, "libraries-removed")).toEqual([]);
  });

  it("archives the LFS files of a replaced library, but not those of --lib", async () => {
    const dataDir = await makeDataDir();
    await addFolder(dataDir, "Songs", OLD); // The same folder on some systems.
    await addFolder(dataDir, "cli", OLD);
    await restoreLibraryFolders(
      dataDir,
      ["songs", "cli"].map((name) => ({ name, createdAt: NEW })),
      { isCliLibrary: (name) => name === "cli" },
    );
    expect(await list(dataDir, "libraries")).toEqual([]);
    expect(await list(dataDir, "lfs")).toEqual(["cli"]);
    expect(await list(dataDir, "libraries-removed")).toEqual([
      expect.stringMatching(/^Songs-\d+$/u),
      expect.stringMatching(/^Songs-\d+\.lfs$/u),
      expect.stringMatching(/^cli-\d+$/u),
    ]);
  });

  it("keeps the LFS files of an archived library", async () => {
    const dataDir = await makeDataDir();
    await addFolder(dataDir, "songs", OLD);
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
    await addFolder(dataDir, "unused", OLD);
    await restoreLibraryFolders(dataDir, [{ name: "songs", createdAt: NEW }]);
    expect(await list(dataDir, "libraries")).toEqual(["songs", "unused"]);
  });

  it("finishes an interrupted removal at the next start", async () => {
    const dataDir = await makeDataDir();
    const store = await createGitAdminStore(dataDir);
    const path = "libraries/songs.json";
    const content = JSON.stringify({
      name: "songs",
      public: true,
      createdAt: OLD,
    });
    await store.commit([{ path, content }], "Add library");
    expect(await store.wasDeleted(path)).toBe(false);
    await store.commit([{ path, content: null }], "Remove library");
    await addFolder(dataDir, "songs", OLD);
    await addFolder(dataDir, "unknown", NEW);
    const server = await startServer({ dataDir, port: 0, host: "127.0.0.1" });
    await server.close();
    expect(await list(dataDir, "libraries")).toEqual(["unknown"]);
    expect(await list(dataDir, "lfs")).toEqual(["unknown"]);
    expect(await list(dataDir, "libraries-removed")).toEqual([
      expect.stringMatching(/^songs-\d+$/u),
      expect.stringMatching(/^songs-\d+\.lfs$/u),
    ]);
  });

  it("moves nothing when the libraries folder links outside the data directory", async () => {
    const dataDir = await makeDataDir();
    const outside = await makeDataDir();
    await addFolder(outside, "songs", OLD);
    await symlink(join(outside, "libraries"), join(dataDir, "libraries"));
    await restoreLibraryFolders(dataDir, [{ name: "songs", createdAt: NEW }]);
    expect(await list(outside, "libraries")).toEqual(["songs"]);
  });

  it("does not serve the songs of a replaced library after a restart", async () => {
    const dataDir = await makeDataDir();
    const path = "libraries/songs.json";
    const setLibrary = async (createdAt: string) => {
      const store = await createGitAdminStore(dataDir);
      const content = JSON.stringify({
        name: "songs",
        public: true,
        createdAt,
      });
      await store.commit([{ path, content }], "Set library");
    };
    const options = { dataDir, port: 0, host: "127.0.0.1" };

    await setLibrary(OLD);
    let server = await startServer(options);
    try {
      await server.libraries
        .get("songs")!
        .commitChanges([{ path: "old.cho", content: "{title: Old}\n" }], {
          message: "Add",
          author: { name: "A", email: "a@test" },
        });
      await server.close();
      server = await startServer(options);
      expect(await list(dataDir, "libraries/songs")).toContain("old.cho");
      await server.close();

      await setLibrary(NEW);
      server = await startServer(options);
      expect(await list(dataDir, "libraries/songs")).not.toContain("old.cho");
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
