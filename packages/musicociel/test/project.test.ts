import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("project scripts", () => {
  it("does not exclude the app from Changesets releases", async () => {
    const changesetConfig = JSON.parse(
      await readFile(
        new URL("../../../.changeset/config.json", import.meta.url),
        "utf8",
      ),
    ) as { ignore?: string[] };

    expect(changesetConfig.ignore ?? []).not.toContain("musicociel");
  });

  it("builds before publishing a release", async () => {
    const rootPackage = JSON.parse(
      await readFile(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };

    expect(rootPackage.scripts.release).toBe(
      "npm run build && changeset publish",
    );
  });
});
