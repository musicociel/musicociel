import { describe, expect, it } from "vitest";
import { appLink, appLinkParams } from "../src/core/app-link.js";

describe("application links", () => {
  it("supports bases with and without trailing slashes", () => {
    expect(appLink("https://h/sub", "/join", { i: "s" })).toBe(
      "https://h/sub/#/join#i=s",
    );
    expect(appLink("https://h/sub/", "/join", { i: "s" })).toBe(
      "https://h/sub/#/join#i=s",
    );
  });

  it("supports an empty base and routes without parameters", () => {
    expect(appLink("", "/join", { i: "s" })).toBe("/#/join#i=s");
    expect(appLink("https://h/sub/", "/join")).toBe("https://h/sub/#/join");
    expect(appLink("", "/join")).toBe("/#/join");
  });

  it("encodes parameter values and round-trips them", () => {
    const link = appLink("https://h/sub/", "/join", {
      i: "space and #/?",
      error: "sign_in_required",
    });
    const params = appLinkParams(new URL(link).hash);
    expect(params.get("i")).toBe("space and #/?");
    expect(params.get("error")).toBe("sign_in_required");
  });

  it("returns no parameters when the route hash has no second hash", () => {
    expect(appLinkParams("#/join").toString()).toBe("");
  });

  it("requires an absolute application route", () => {
    expect(() => appLink("", "join")).toThrow("App route must start with /");
  });
});
