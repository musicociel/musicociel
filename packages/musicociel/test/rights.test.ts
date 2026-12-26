import { describe, expect, it } from "vitest";
import {
  expandRights,
  DISPLAY_ASSIGNMENT_SESSION_RIGHT,
  hasDisplayAssignmentSessionRight,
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
    expect(scopeKind("display:device")).toBe("display");
    expect(scopeKind("library:")).toBeUndefined();
    expect(scopeKind("other:scope")).toBeUndefined();
    expect(rightsForScope("server")).toEqual(SERVER_RIGHTS);
    expect(rightsForScope("library:songs")).toEqual(LIBRARY_RIGHTS);
    expect(rightsForScope("session:room")).toEqual(SESSION_RIGHTS);
    expect(rightsForScope("other:scope")).toEqual([]);
  });

  it("returns transitive implications within each scope", () => {
    expect(DISPLAY_ASSIGNMENT_SESSION_RIGHT).toBe("admin");
    expect(hasDisplayAssignmentSessionRight(["view", "admin"])).toBe(true);
    expect(hasDisplayAssignmentSessionRight(["view"])).toBe(false);
    expect(impliedRights("library:songs", "admin")).toEqual(["edit", "view"]);
    expect(impliedRights("session:room", "admin")).toEqual([
      "view",
      "setSong",
      "setSlide",
      "editPlan",
      "listParticipants",
    ]);
    expect(impliedRights("session:room", "setSlide")).toEqual(["view"]);
    expect(impliedRights("session:room", "setSong")).toEqual([
      "setSlide",
      "view",
    ]);
    expect(impliedRights("server", "admin")).toEqual([
      "edit",
      "createSessions",
    ]);
    expect(impliedRights("server", "display")).toEqual([]);
    expect(impliedRights("server", "localSignup")).toEqual([]);
    expect(rightsForScope("display:device-id")).toEqual(["use"]);
    expect(
      expandRights("server", new Set(["admin"]), () => new Set(["admin"])),
    ).toEqual(new Set(["admin", "edit", "createSessions"]));
  });

  it("expands direct and server-level rights without crossing unrelated scopes", () => {
    const none = () => new Set<string>();
    expect(expandRights("library:songs", new Set(["admin"]), none)).toEqual(
      new Set(["admin", "edit", "view"]),
    );
    expect(expandRights("session:room", new Set(["admin"]), none)).toEqual(
      new Set(SESSION_RIGHTS),
    );
    expect(expandRights("session:room", new Set(["setSong"]), none)).toEqual(
      new Set(["setSong", "setSlide", "view"]),
    );
    expect(
      expandRights("library:songs", new Set(), () => new Set(["edit"])),
    ).toEqual(new Set(["edit", "view"]));
    expect(
      expandRights("session:room", new Set(), () => new Set(["edit"])),
    ).toEqual(new Set());
    expect(
      expandRights("session:room", new Set(), () => new Set(["admin"])),
    ).toEqual(new Set(SESSION_RIGHTS));
    expect(
      expandRights("display:screen", new Set(), () => new Set(["admin"])),
    ).toEqual(new Set(["use"]));
  });
});
