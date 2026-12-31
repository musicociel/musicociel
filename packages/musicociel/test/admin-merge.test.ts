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
const library = (id: string, name = "songs") => ({
  id,
  name,
});
const grants = (scope: string, subject: string) => ({
  [`grants/${scopeFileId(scope)}.json`]: {
    scope,
    records: [{ id: subject, scope, subject, roles: ["owner"] }],
  },
});

describe("mergeAdminRepositories", () => {
  it("renames the venue's library display name on a name clash without moving its rights", () => {
    expect(
      merge(
        {},
        {
          "libraries/lib-venue.json": library("lib-venue"),
          ...grants("library:lib-venue", "user:x"),
        },
        {
          "libraries/lib-primary.json": library("lib-primary"),
          ...grants("library:lib-primary", "user:y"),
        },
      ),
    ).toEqual({
      "libraries/lib-primary.json": library("lib-primary"),
      "libraries/lib-venue.json": library("lib-venue", "songs-venue-booth"),
      ...grants("library:lib-primary", "user:y"),
      ...grants("library:lib-venue", "user:x"),
    });
  });

  it("lets a primary rename win a display name used by an existing venue library", () => {
    const base = {
      "libraries/lib-venue.json": library("lib-venue"),
      "libraries/lib-primary.json": library("lib-primary", "other"),
    };
    expect(
      merge(base, base, {
        "libraries/lib-venue.json": library("lib-venue"),
        "libraries/lib-primary.json": library("lib-primary", "songs"),
      }),
    ).toEqual({
      "libraries/lib-venue.json": library("lib-venue", "songs-venue-booth"),
      "libraries/lib-primary.json": library("lib-primary", "songs"),
    });
  });

  it("drops rights added to a library that the other side removed", () => {
    const base = {
      "libraries/lib-songs.json": library("lib-songs"),
    };
    expect(
      merge(base, { ...base, ...grants("library:lib-songs", "user:x") }, {}),
    ).toEqual({});
  });

  it("keeps old rights and settings away from a recreated library", () => {
    const old = {
      "libraries/lib-old.json": library("lib-old"),
    };
    const venue = {
      "libraries/lib-old.json": library("lib-old"),
      ...grants("library:lib-old", "user:x"),
    };
    const recreated = {
      "libraries/lib-new.json": library("lib-new"),
      ...grants("library:lib-new", "user:y"),
    };
    expect(merge(old, venue, recreated)).toEqual(recreated);
    expect(merge(old, recreated, venue)).toEqual(recreated);
  });

  it("keeps links made for a removed library away from a later one", () => {
    const link = (...scopes: string[]) => ({
      id: "l",
      grants: scopes.map((scope) => ({ scope, roles: ["viewer"] })),
    });
    const old = {
      "libraries/lib-old.json": library("lib-old"),
    };
    const venue = {
      ...old,
      "passes/a.json": link("library:lib-old"),
      "passes/b.json": link("library:lib-old", "library:other"),
      "invites/c.json": link("library:lib-old"),
      "invites/d.json": { ...link("library:lib-old"), groups: ["g"] },
      "pairings/e.json": link("library:lib-old"),
    };
    const kept = {
      "passes/b.json": link("library:other"),
      "invites/d.json": { ...link(), groups: ["g"] },
      "pairings/e.json": link(),
    };
    const recreated = {
      "libraries/lib-new.json": library("lib-new"),
    };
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
