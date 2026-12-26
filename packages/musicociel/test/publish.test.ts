import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryPublicationStore } from "@musicociel/publication/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  readLibraryCache,
  syncLibraryPublication,
} from "../src/client/lib/library.js";
import { publishSite, runPublishCli } from "../src/server/publish.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("static site publication", () => {
  it("publishes songs and setlists and syncs cleanly under a subpath", async () => {
    const sourceDir = await makeTempDir("musicociel-pub-src-");
    const clientDir = await makeTempDir("musicociel-pub-client-");
    const outDir = await makeTempDir("musicociel-pub-out-");

    await writeFile(
      join(clientDir, "index.html"),
      '<!doctype html><html><head><link rel="icon" href="/favicon.ico" /><link href="/_app/start.js" rel="modulepreload" /></head><body><script>import("/_app/start.js"); const u = \'/service-worker.js\';</script></body></html>',
    );
    await writeFile(join(clientDir, "server.json"), '{"mode":"server"}');

    await writeFile(
      join(sourceDir, "grace.cho"),
      "{title: Amazing Grace}\n{key: G}\nA[G]mazing grace\n",
    );
    await mkdir(join(sourceDir, "hymns"), { recursive: true });
    await writeFile(
      join(sourceDir, "hymns", "joy.cho"),
      "{title: Joyful}\n[C]Joyful\n",
    );
    await writeFile(
      join(sourceDir, "sunday.musicociel"),
      "format: musicociel/1\ntype: setlist\ntitle: Sunday\nentries:\n  - id: grace\n    extends: grace.cho\n",
    );
    await writeFile(join(sourceDir, "notes.txt"), "not a song");
    await writeFile(join(sourceDir, ".secret.cho"), "{title: Hidden}\n");

    const result = await publishSite({
      sources: [{ dir: sourceDir, name: "demo" }],
      outDir,
      clientDir,
    });

    expect(result.libraries).toHaveLength(1);
    expect(result.libraries[0]!.name).toBe("demo");
    expect(result.libraries[0]!.songs).toBe(2);
    expect(result.libraries[0]!.setlists).toBe(1);
    expect(result.libraries[0]!.files).toBe(3);
    expect(result.libraries[0]!.head).toMatch(/^[0-9a-f]{40}$/);

    expect(existsSync(join(outDir, ".nojekyll"))).toBe(true);
    expect(existsSync(join(outDir, "index.html"))).toBe(true);
    expect(existsSync(join(outDir, "server.json"))).toBe(false);
    const publishedHtml = await readFile(join(outDir, "index.html"), "utf8");
    expect(publishedHtml).toContain('href="./favicon.ico"');
    expect(publishedHtml).toContain('href="./_app/start.js"');
    expect(publishedHtml).toContain('import("./_app/start.js")');
    expect(publishedHtml).toContain("'./service-worker.js'");

    const manifest = JSON.parse(
      await readFile(join(outDir, "publications.json"), "utf8"),
    ) as Array<{
      name: string;
      head: string;
      rights: { view: boolean; edit: boolean };
    }>;
    expect(manifest).toHaveLength(1);
    expect(manifest[0]!.name).toBe("demo");
    expect(manifest[0]!.head).toBe(result.libraries[0]!.head);
    expect(manifest[0]!.rights).toEqual({
      view: true,
      edit: false,
      admin: false,
    });

    // Verify deterministic hash on re-publish of identical files
    const second = await publishSite({
      sources: [{ dir: sourceDir, name: "demo" }],
      outDir,
      clientDir,
    });
    expect(second.libraries[0]!.head).toBe(result.libraries[0]!.head);

    // Sync via staticMode under a subpath (like GitHub Pages https://example.org/musicociel/)
    const store = new MemoryPublicationStore();
    const staticFetcher: typeof fetch = async (input) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      const prefix = "/musicociel/";
      if (!url.pathname.startsWith(prefix)) {
        return new Response("Not found", { status: 404 });
      }
      const rel = url.pathname
        .slice(prefix.length)
        .split("/")
        .map(decodeURIComponent);
      const fullPath = join(outDir, ...rel);
      try {
        const bytes = await readFile(fullPath);
        return new Response(bytes, { status: 200 });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    };

    await syncLibraryPublication(
      manifest[0]!,
      store,
      "https://example.org",
      staticFetcher,
      {
        staticMode: true,
        pageUrl: "https://example.org/musicociel/#/lib/demo",
      },
    );

    const cached = await readLibraryCache(store);
    expect(cached.songs.map((s) => s.title).sort()).toEqual([
      "Amazing Grace",
      "Joyful",
    ]);
    expect(cached.setlists).toEqual([
      { path: "sunday.musicociel", title: "Sunday" },
    ]);
  });

  it("uses git HEAD as publication version when source is a git repository", async () => {
    const repoDir = await makeTempDir("musicociel-pub-git-");
    const clientDir = await makeTempDir("musicociel-pub-client-");
    const outDir = await makeTempDir("musicociel-pub-out-");

    await writeFile(
      join(clientDir, "index.html"),
      "<!doctype html><html></html>",
    );
    await writeFile(join(repoDir, "song.cho"), "{title: Git Song}\n[G]Hello\n");

    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], {
      cwd: repoDir,
    });
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
    }).trim();

    const result = await publishSite({
      sources: [{ dir: repoDir, name: "gitlib" }],
      outDir,
      clientDir,
    });
    expect(result.libraries[0]!.head).toBe(head);
  });

  it("handles CLI flags and error reporting in runPublishCli", async () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runPublishCli(["--help"], {
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      }),
    ).toBe(0);
    expect(out.join("\n")).toContain("musicociel publish");

    expect(
      await runPublishCli(["/some/dir"], {
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain("--out");
  });
});
