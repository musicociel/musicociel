import { describe, expect, it } from "vitest";
import {
  expandRights,
  impliedRights,
  LIBRARY_RIGHTS,
  rightsForScope,
  scopeKind,
  SERVER_RIGHTS,
  SESSION_RIGHTS,
} from "../src/protocol/rights.js";

describe("access rights", () => {
  it("classifies scopes and returns rights only for known scope kinds", () => {
    expect(scopeKind("server")).toBe("server");
    expect(scopeKind("library:songs")).toBe("library");
    expect(scopeKind("session:room")).toBe("session");
    expect(scopeKind("library:")).toBeUndefined();
    expect(scopeKind("other:scope")).toBeUndefined();
    expect(rightsForScope("server")).toEqual(SERVER_RIGHTS);
    expect(rightsForScope("library:songs")).toEqual(LIBRARY_RIGHTS);
    expect(rightsForScope("session:room")).toEqual(SESSION_RIGHTS);
    expect(rightsForScope("other:scope")).toEqual([]);
  });

  it("returns transitive implications within each scope", () => {
    expect(impliedRights("library:songs", "admin")).toEqual(["edit", "view"]);
    expect(impliedRights("session:room", "manageRights")).toEqual([
      "listParticipants",
      "view",
    ]);
    expect(impliedRights("session:room", "setSlide")).toEqual(["view"]);
    expect(impliedRights("server", "admin")).toEqual([
      "edit",
      "createSessions",
    ]);
  });

  it("expands direct and server-level rights without crossing unrelated scopes", () => {
    const none = () => new Set<string>();
    expect(expandRights("library:songs", new Set(["admin"]), none)).toEqual(
      new Set(["admin", "edit", "view"]),
    );
    expect(
      expandRights("session:room", new Set(["manageRights"]), none),
    ).toEqual(new Set(["manageRights", "listParticipants", "view"]));
    expect(
      expandRights("library:songs", new Set(), () => new Set(["edit"])),
    ).toEqual(new Set(["edit", "view"]));
    expect(
      expandRights("session:room", new Set(), () => new Set(["edit"])),
    ).toEqual(new Set());
    expect(
      expandRights("session:room", new Set(), () => new Set(["admin"])),
    ).toEqual(new Set(SESSION_RIGHTS));
  });
});
