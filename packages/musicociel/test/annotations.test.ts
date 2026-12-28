import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "@musicociel/chordpro";
import type { Annotation } from "@musicociel/format";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAnchor,
  inlineNotesKey,
  mergeById,
  placeAnnotation,
  reanchor,
  songLines,
  songNotesPath,
} from "../src/core/annotations.js";
import {
  createMusicocielAuthPolicy,
  personalLibraryName,
} from "../src/protocol/rights.js";
import { startServer, type RunningServer } from "../src/server/start.js";

const song = parse(`{title: Grace}
{key: G}
{start_of_verse: Verse 1}
[G]Amazing grace how sweet the sound
That saved a wretch like me
{end_of_verse}
{start_of_verse: Verse 2}
Twas grace that taught my heart to fear
And grace my fears relieved
{end_of_verse}`);

const anchorOf = (text: string, word: string) => {
  const line = songLines(song).find((item) => item.text === text)!;
  const start = text.indexOf(word);
  return createAnchor(song, line, start, start + word.length);
};

describe("re-anchoring", () => {
  const anchor = anchorOf("And grace my fears relieved", "grace");

  it("follows the quoted words and tells repeated words apart", () => {
    const moved = parse(`{start_of_chorus}
A new grace line
{end_of_chorus}
${song.lines.map((line) => line.raw).join("\n")}`);
    const match = reanchor(moved, anchor)!;
    expect(match.line.text).toBe("And grace my fears relieved");
    expect(match.line.text.slice(match.start, match.end)).toBe("grace");
  });

  it("falls back to a similar line of the same section, then the position", () => {
    const line = anchorOf(
      "And grace my fears relieved",
      "And grace my fears relieved",
    );
    const edited = parse(`{start_of_verse: Verse 2}
Something else entirely
And grace my fear relieves
{end_of_verse}`);
    expect(reanchor(edited, line)?.line.text).toBe(
      "And grace my fear relieves",
    );
    const reworded = parse(`{start_of_verse: Verse 2}
x
And mercy all my fears removed
{end_of_verse}`);
    expect(reanchor(reworded, line)?.line.text).toBe(
      "And mercy all my fears removed",
    );
  });

  it("detaches a note whose text is gone", () => {
    expect(reanchor(parse("Unrelated words only"), anchor)).toBeUndefined();
  });

  it("transposes chord notes when the key of the song changes", () => {
    const annotation: Annotation = {
      id: "c",
      type: "chord",
      chord: "Em7",
      replaces: "G",
      baseKey: "G",
      created: "1",
      updated: "1",
      anchor,
    };
    expect(placeAnnotation(song, annotation, "A").annotation).toMatchObject({
      chord: "F#m7",
      replaces: "A",
    });
    expect(placeAnnotation(song, annotation, "G").annotation.chord).toBe("Em7");
  });

  it("keeps the newest version of a note", () => {
    const items = ["2", "1"].map((updated) => ({
      annotation: { id: "a", updated } as Annotation,
    }));
    expect(mergeById(items)).toEqual([items[0]]);
  });
});

describe("notes files", () => {
  it("keys inline songs by entry, else by their lyrics", () => {
    expect(inlineNotesKey(song, "entry-1")).toBe("entry-1");
    expect(inlineNotesKey(song, "../x")).toBe("---x");
    const key = inlineNotesKey(song);
    expect(key).toMatch(/^[0-9a-f]{64}$/u);
    const restyled = parse(
      song.lines.map((line) => line.raw.toUpperCase()).join("\n"),
    );
    expect(songLines(restyled).length).toBeGreaterThan(0);
    expect(inlineNotesKey(parse("Amazing, grace!\n[C]how sweet"))).toBe(
      inlineNotesKey(parse("amazing grace\nHOW SWEET")),
    );
    expect(songNotesPath("local:library", "a/b.cho")).toBe(
      "notes/local-library/a/b.cho.musicociel",
    );
  });
});

const servers: RunningServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

describe("personal libraries", () => {
  it("are denied to everyone else, administrators included", () => {
    const restrict = createMusicocielAuthPolicy().restrict!;
    const scope = `library:${personalLibraryName("ann")}`;
    expect(restrict({ user: { id: "ann" } }, scope, "owner")).toBe(false);
    expect(restrict({ user: { id: "admin" } }, scope, "viewer")).toBe(true);
    expect(restrict({}, scope, "viewer")).toBe(true);
    expect(restrict({}, "library:band", "viewer")).toBe(false);
  });

  it("are created on first use and only serve their user", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "mc-notes-"));
    dirs.push(dataDir);
    const server = await startServer({ dataDir, port: 0, host: "127.0.0.1" });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;
    const request = async (
      path: string,
      cookie: string,
      method = "GET",
      body?: unknown,
    ) => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        ...(body === undefined
          ? {}
          : {
              body: typeof body === "string" ? body : JSON.stringify(body),
            }),
      });
      return {
        status: response.status,
        cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
        body: (await response.json().catch(() => undefined)) as any,
      };
    };
    const secret = (await server.getBootstrapUrl())!.split("#i=")[1];
    const admin = await request("/api/auth/signup", "", "POST", {
      username: "admin",
      name: "Admin",
      password: "admin-password-123",
      inviteSecret: secret,
    });
    await request("/api/auth/users", admin.cookie, "POST", {
      username: "bob",
      password: "bob-password-123",
    });
    const bob = await request("/api/auth/login", "", "POST", {
      username: "bob",
      password: "bob-password-123",
    });
    expect(bob.status).toBe(200);

    expect((await request("/api/libraries/personal", "", "POST")).status).toBe(
      403,
    );
    const personal = await request(
      "/api/libraries/personal",
      bob.cookie,
      "POST",
    );
    const name = personal.body.name as string;
    expect(name).toMatch(/^personal-[0-9a-f]{32}$/u);
    const file = `/api/libraries/${name}/files/_inline/e1.musicociel`;
    const written = await request(
      file,
      bob.cookie,
      "PUT",
      "format: musicociel/1\nannotations: []\n",
    );
    expect(written.status).toBeLessThan(300);
    expect((await request("/api/notes?key=e1", bob.cookie)).body).toMatchObject(
      [{ library: name, personal: true, writable: true }],
    );

    expect((await request("/api/notes?key=e1", admin.cookie)).body).toEqual([]);
    for (const cookie of [admin.cookie, ""]) {
      expect((await request(file, cookie)).status).toBeGreaterThanOrEqual(401);
    }
    for (const cookie of [admin.cookie, bob.cookie]) {
      const listed = await request("/api/libraries", cookie);
      expect(JSON.stringify(listed.body)).not.toContain(name);
    }
    expect(
      (await request("/api/libraries", admin.cookie, "POST", { name })).status,
    ).toBe(400);
    expect(
      (await request("/api/notes?library=a&path=../..", bob.cookie)).status,
    ).toBe(400);
  });
});
