import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { validateConfigFile } from "../src/server/config.js";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

describe("config.yml schema", () => {
  it("validates the documented examples", async () => {
    for (const path of [
      "docs/config.example.yml",
      "deploy/config.local-peer.example.yml",
    ]) {
      const value = parse(
        await readFile(resolve(repositoryRoot, path), "utf8"),
      );
      expect(() => validateConfigFile(value), path).not.toThrow();
    }
  });

  it("rejects feature enablement and inline secrets", () => {
    expect(() =>
      validateConfigFile({ ui: { features: { sessions: true } } }),
    ).toThrow(/schema validation/u);
    expect(() =>
      validateConfigFile({
        smtp: {
          host: "smtp.example.test",
          port: 25,
          from: "test@example.test",
          password: "inline-secret",
        },
      }),
    ).toThrow(/schema validation/u);
  });
});
