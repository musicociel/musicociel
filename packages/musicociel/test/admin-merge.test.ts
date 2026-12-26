import { describe, expect, it } from "vitest";
import { formatEntityJson, scopeFileId } from "@musicociel/auth/server";
import { mergeAdminRepositories } from "../src/server/admin-merge.js";

type Entities = Record<string, unknown>;

const files = (entities: Entities) =>
  new Map(
    Object.entries(entities).map(([path, value]) => [
      path,
      formatEntityJson(value),
    ]),
  );
const merge = (base: Entities, ours: Entities, theirs: Entities) =>
  Object.fromEntries(
    [
      ...mergeAdminRepositories(
        files(base),
        files(ours),
        files(theirs),
        "Venue Booth",
      ),
    ].map(([path, raw]) => [path, JSON.parse(raw) as unknown]),
  );
const library = (createdAt: string, name = "songs") => ({
  name,
  public: false,
  createdAt,
});
const grants = (scope: string, subject: string) => ({
  [`grants/${scopeFileId(scope)}.json`]: {
    scope,
    records: [{ id: subject, scope, subject, roles: ["owner"] }],
  },
});

describe("mergeAdminRepositories", () => {
  it("renames the venue's library and its rights on a name clash", () => {
    expect(
      merge(
        {},
        {
          "libraries/songs.json": library("2026-01-02"),
          ...grants("library:songs", "user:x"),
        },
        {
          "libraries/songs.json": library("2026-01-01"),
          ...grants("library:songs", "user:y"),
        },
      ),
    ).toEqual({
      "libraries/songs.json": library("2026-01-01"),
      "libraries/songs-venue-booth.json": library(
        "2026-01-02",
        "songs-venue-booth",
      ),
      ...grants("library:songs", "user:y"),
      ...grants("library:songs-venue-booth", "user:x"),
    });
  });

  it("drops rights added to a library that the other side removed", () => {
    const base = { "libraries/songs.json": library("2026-01-01") };
    expect(
      merge(base, { ...base, ...grants("library:songs", "user:x") }, {}),
    ).toEqual({});
  });

  it("keeps old rights and settings away from a recreated library", () => {
    const old = { "libraries/songs.json": library("2026-01-01") };
    const venue = {
      "libraries/songs.json": { ...library("2026-01-01"), public: true },
      ...grants("library:songs", "user:x"),
    };
    const recreated = {
      "libraries/songs.json": library("2026-01-02"),
      ...grants("library:songs", "user:y"),
    };
    expect(merge(old, venue, recreated)).toEqual(recreated);
    expect(merge(old, recreated, venue)).toEqual(recreated);
  });

  it("keeps links made for a removed library away from a later one", () => {
    const link = (...scopes: string[]) => ({
      id: "l",
      grants: scopes.map((scope) => ({ scope, roles: ["viewer"] })),
    });
    const old = { "libraries/songs.json": library("2026-01-01") };
    const venue = {
      ...old,
      "passes/a.json": link("library:songs"),
      "passes/b.json": link("library:songs", "library:other"),
      "invites/c.json": link("library:songs"),
      "invites/d.json": { ...link("library:songs"), groups: ["g"] },
      "pairings/e.json": link("library:songs"),
    };
    const kept = {
      "passes/b.json": link("library:other"),
      "invites/d.json": { ...link(), groups: ["g"] },
      "pairings/e.json": link(),
    };
    const recreated = { "libraries/songs.json": library("2026-01-02") };
    expect(merge(old, venue, recreated)).toEqual({ ...recreated, ...kept });
    expect(merge(old, recreated, venue)).toEqual({ ...recreated, ...kept });
    expect(merge(old, venue, {})).toEqual(kept);
  });

  it("keeps a screen in one Display Group and forgets removed screens", () => {
    const group = (id: string, ...displayClientIds: string[]) => ({
      [`display-groups/${id}.json`]: { id, name: id, displayClientIds },
    });
    const screens = { "clients/s1.json": { id: "s1" } };
    const base = {
      ...screens,
      "clients/s2.json": { id: "s2" },
      ...group("a", "s2"),
      ...group("b"),
    };
    expect(
      merge(
        base,
        { ...base, ...group("a", "s2", "s1") },
        { ...screens, ...group("a"), ...group("b", "s1") },
      ),
    ).toEqual({ ...screens, ...group("a"), ...group("b", "s1") });
  });
});
