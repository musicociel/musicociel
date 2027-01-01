import { describe, expect, it } from "vitest";
import {
  musicocielBuildInfo,
  musicocielViteDefines,
} from "../scripts/build-info.mjs";
import {
  experimentalBuild,
  isExperimentalVersion,
  isHostedAppUrl,
  musicocielCommit,
  musicocielVersion,
} from "../src/client/lib/build-info.js";

describe("build metadata", () => {
  it("treats versions containing a dash as experimental prereleases", () => {
    expect(isExperimentalVersion("1.2.3-beta.1")).toBe(true);
    expect(isExperimentalVersion("0.1.0-rc")).toBe(true);
    expect(isExperimentalVersion("1.2.3")).toBe(false);
    expect(isExperimentalVersion("0.0.0")).toBe(false);
    expect(experimentalBuild).toBe(isExperimentalVersion(musicocielVersion));
  });

  it("recognizes only the canonical hosted static app origin", () => {
    expect(isHostedAppUrl("https://app.musicociel.fr/")).toBe(true);
    expect(isHostedAppUrl("https://app.musicociel.fr/#/about")).toBe(true);
    expect(isHostedAppUrl("https://musicociel.fr/")).toBe(false);
    expect(isHostedAppUrl("http://app.musicociel.fr/")).toBe(false);
  });

  it("uses explicit release metadata before package or repository fallbacks", () => {
    const previousVersion = process.env.MUSICOCIEL_VERSION;
    const previousCommit = process.env.MUSICOCIEL_COMMIT;
    process.env.MUSICOCIEL_VERSION = "1.2.3-rc.1";
    process.env.MUSICOCIEL_COMMIT = "abc123";
    try {
      expect(musicocielBuildInfo()).toEqual({
        version: "1.2.3-rc.1",
        commit: "abc123",
      });
      expect(JSON.parse(musicocielViteDefines().__MUSICOCIEL_VERSION__!)).toBe(
        "1.2.3-rc.1",
      );
      expect(JSON.parse(musicocielViteDefines().__MUSICOCIEL_COMMIT__!)).toBe(
        "abc123",
      );
    } finally {
      if (previousVersion === undefined) delete process.env.MUSICOCIEL_VERSION;
      else process.env.MUSICOCIEL_VERSION = previousVersion;
      if (previousCommit === undefined) delete process.env.MUSICOCIEL_COMMIT;
      else process.env.MUSICOCIEL_COMMIT = previousCommit;
    }
  });

  it("embeds non-empty development metadata", () => {
    expect(musicocielVersion).toMatch(/^\d+\.\d+\.\d+/u);
    expect(musicocielCommit).not.toBe("");
  });
});
