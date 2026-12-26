import { describe, expect, it } from "vitest";
import {
  formatEntityJson,
  mergeAdminFiles,
  scopeFileId,
} from "../src/server.js";

type Entities = Record<string, unknown>;

const serverGrants = `grants/${scopeFileId("server")}.json`;
const songsGrants = `grants/${scopeFileId("library:songs")}.json`;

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
      ...mergeAdminFiles(files(base), files(ours), files(theirs), {
        peerId: "Venue",
        admin: { scope: "server", role: "admin" },
      }),
    ].map(([path, raw]) => [path, JSON.parse(raw) as unknown]),
  );
const user = (id: string, extra: Entities = {}) => ({
  id,
  name: id,
  identities: [],
  sessionVersion: 1,
  ...extra,
});
const grants = (scope: string, ...entries: [string, ...string[]][]) => ({
  scope,
  records: entries.map(([subject, ...roles]) => ({
    id: `${subject}-${roles.join("+")}`,
    subject,
    roles,
  })),
});

describe("mergeAdminFiles", () => {
  it("keeps different records, different fields and both sides' set additions", () => {
    const group = { id: "g", name: "Band", members: ["user:a", "user:b"] };
    expect(
      merge(
        { "users/a.json": user("a"), "groups/g.json": group },
        {
          "users/a.json": user("a", { name: "Ann" }),
          "users/x.json": user("x"),
          "groups/g.json": { ...group, members: ["user:a", "user:x"] },
        },
        {
          "users/a.json": user("a", { email: "a@test" }),
          "users/y.json": user("y"),
          "groups/g.json": {
            ...group,
            name: "Choir",
            members: ["user:a", "user:b", "user:y"],
          },
        },
      ),
    ).toEqual({
      "users/a.json": user("a", { name: "Ann", email: "a@test" }),
      "users/x.json": user("x"),
      "users/y.json": user("y"),
      "groups/g.json": {
        id: "g",
        name: "Choir",
        members: ["user:a", "user:y", "user:x"],
      },
    });
  });

  it("lets removals and disabling win over edits on either side", () => {
    const base = {
      "users/a.json": user("a"),
      "users/b.json": user("b"),
      [songsGrants]: grants("library:songs", ["user:a", "viewer"]),
    };
    const edited = {
      "users/a.json": user("a", { name: "Ann" }),
      "users/b.json": user("b", { name: "Bob" }),
      [songsGrants]: grants(
        "library:songs",
        ["user:a", "viewer"],
        ["user:b", "editor"],
      ),
    };
    const removed = { "users/b.json": user("b", { disabled: true }) };
    const expected = {
      "users/b.json": user("b", { name: "Bob", disabled: true }),
      [songsGrants]: grants("library:songs", ["user:b", "editor"]),
    };
    expect(merge(base, edited, removed)).toEqual(expected);
    expect(merge(base, removed, edited)).toEqual(expected);
  });

  it("prefers the primary's password and ends all sessions when both changed it", () => {
    const changed = (passwordHash: string) => ({
      "users/a.json": user("a", { passwordHash, sessionVersion: 2 }),
    });
    expect(
      merge(
        { "users/a.json": user("a", { passwordHash: "old" }) },
        changed("venue"),
        changed("primary"),
      ),
    ).toEqual({
      "users/a.json": user("a", { passwordHash: "primary", sessionVersion: 3 }),
    });
  });

  it("removes the rights that each side removed from one grant", () => {
    const rights = (...roles: string[]) => ({
      [songsGrants]: grants("library:songs", ["group:g", ...roles]),
    });
    expect(
      merge(rights("view", "edit", "pull"), rights("view", "edit"), {
        ...rights("view", "pull"),
      }),
    ).toMatchObject({ [songsGrants]: { records: [{ roles: ["view"] }] } });
  });

  it("adds up invite uses", () => {
    const invite = (uses: number) => ({ "invites/i.json": { id: "i", uses } });
    expect(merge(invite(1), invite(2), invite(4))).toEqual(invite(5));
    expect(merge(invite(0), invite(1), invite(1))).toEqual(invite(2));
  });

  it("renames the venue account when both sides created the same username", () => {
    const merged = merge(
      {},
      { "users/x.json": user("x", { localUsername: "ann" }) },
      { "users/y.json": user("y", { localUsername: "ann" }) },
    );
    expect(merged["users/x.json"]).toMatchObject({
      localUsername: "ann-venue",
    });
    expect(merged["users/y.json"]).toMatchObject({ localUsername: "ann" });
  });

  it("joins accounts created on both sides for the same OIDC identity", () => {
    const identities = [{ provider: "sso", subject: "1" }];
    expect(
      merge(
        {},
        {
          "users/x.json": user("x", { identities }),
          [songsGrants]: grants("library:songs", ["user:x", "editor"]),
        },
        { "users/y.json": user("y", { identities }) },
      ),
    ).toMatchObject({
      "users/y.json": { id: "y" },
      [songsGrants]: { records: [{ subject: "user:y", roles: ["editor"] }] },
    });
  });

  it("never marks a changed email verified because the old one was", () => {
    const at = (email: string, emailVerified: boolean) => ({
      "users/a.json": user("a", { email, emailVerified }),
    });
    const base = at("old@x", false);
    for (const [ours, theirs] of [
      [at("new@x", false), at("old@x", true)],
      [at("old@x", true), at("new@x", false)],
    ] as const)
      expect(merge(base, ours, theirs)).toMatchObject(at("new@x", false));
    expect(merge(base, base, at("old@x", true))).toMatchObject(
      at("old@x", true),
    );
  });

  it("keeps a joined account disabled when only the venue disabled it", () => {
    const identities = [{ provider: "sso", subject: "1" }];
    const x = { "users/x.json": user("x", { identities, disabled: true }) };
    const y = { "users/y.json": user("y", { identities }) };
    const disabled = { "users/y.json": { id: "y", disabled: true } };
    expect(merge({}, x, y)).toMatchObject(disabled);
    const unlinked = { "users/y.json": user("y") };
    expect(merge(unlinked, { ...unlinked, ...x }, y)).toMatchObject(disabled);
  });

  it("keeps the primary's admins when the merge would leave none", () => {
    const users = { "users/a.json": user("a"), "users/b.json": user("b") };
    const admins = (...ids: string[]) => ({
      ...users,
      [serverGrants]: grants(
        "server",
        ...ids.map((id): [string, string] => [`user:${id}`, "admin"]),
      ),
    });
    expect(merge(admins("a", "b"), admins("a"), admins("b"))).toEqual(
      admins("b"),
    );
  });

  it("re-enables the last admin without restoring a replaced password", () => {
    const side = (a: Entities, b: Entities) => ({
      "users/a.json": user("a", a),
      "users/b.json": user("b", b),
      [serverGrants]: grants(
        "server",
        ["user:a", "admin"],
        ["user:b", "admin"],
      ),
    });
    const merged = merge(
      side({ passwordHash: "old" }, {}),
      side({ passwordHash: "new", sessionVersion: 2, disabled: true }, {}),
      side({ passwordHash: "old" }, { disabled: true }),
    );
    expect(merged["users/a.json"]).toEqual(
      user("a", { passwordHash: "new", sessionVersion: 2 }),
    );
  });

  it("restores only the admin right when no admin is left", () => {
    const users = {
      "users/a.json": user("a"),
      "users/b.json": user("b"),
      "users/c.json": user("c"),
    };
    const team = (...members: string[]) => ({
      "groups/g.json": { id: "g", name: "g", members },
    });
    const base = {
      ...users,
      ...team("user:b", "user:c"),
      [serverGrants]: grants(
        "server",
        ["group:g", "admin"],
        ["user:a", "admin"],
        ["user:c", "create"],
      ),
    };
    const venue = {
      ...users,
      ...team(),
      [serverGrants]: grants("server", ["user:a", "admin"]),
    };
    const primary = {
      ...base,
      ...team("user:b"),
      [serverGrants]: grants(
        "server",
        ["group:g", "admin"],
        ["user:c", "create"],
      ),
    };
    expect(merge(base, venue, primary)).toEqual({
      ...users,
      ...team(),
      [serverGrants]: {
        scope: "server",
        records: [{ id: "b", subject: "user:b", roles: ["admin"] }],
      },
    });
  });

  it("does not restore an admin while an OIDC group still has that right", () => {
    const users = { "users/a.json": user("a"), "users/b.json": user("b") };
    const oidc: [string, string] = ["group:sso-admins", "admin"];
    const side = (...admins: string[]) => ({
      ...users,
      [serverGrants]: grants(
        "server",
        oidc,
        ...admins.map((id): [string, string] => [`user:${id}`, "admin"]),
      ),
    });
    expect(merge(side("a", "b"), side("a"), side("b"))).toEqual(side());
  });

  it("drops tokens made from a sign-in that the other side unlinked", () => {
    const linked = user("a", {
      identities: [{ provider: "sso", subject: "1" }],
    });
    const plain = { "pats/p.json": { id: "p", userId: "a" } };
    const venue = {
      "users/a.json": linked,
      ...plain,
      "pats/s.json": { id: "s", userId: "a", sessionGroups: ["band"] },
    };
    const primary = { "users/a.json": user("a", { sessionVersion: 2 }) };
    expect(merge({ "users/a.json": linked }, venue, primary)).toEqual({
      ...primary,
      ...plain,
    });
  });

  it("disables the primary's account for a sign-in disabled at the venue", () => {
    const identities = [{ provider: "sso", subject: "1" }];
    const venue = {
      "users/x.json": user("x", {
        identities,
        localUsername: "x",
        disabled: true,
      }),
    };
    const primary = { "users/y.json": user("y", { identities }) };
    expect(merge({}, venue, primary)).toMatchObject({
      "users/x.json": { identities: [], disabled: true },
      "users/y.json": { identities, disabled: true },
    });
  });
});
