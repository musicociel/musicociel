import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function explicitKeys(source: string, exportName: string): Set<string> {
  const body = source
    .split(`export const ${exportName}: AuthUiMessages = {`, 2)[1]
    ?.split("\n};", 1)[0];
  if (!body) throw new Error(`Missing ${exportName} catalog`);
  return new Set(
    [...body.matchAll(/^ {2}([a-zA-Z0-9_]+):/gmu)].map((match) => match[1]!),
  );
}

describe("auth-ui message catalogs", () => {
  it("requires an explicit translation decision for every user-facing key", () => {
    const source = readFileSync(
      join(import.meta.dirname, "../src/browser/messages.ts"),
      "utf8",
    );
    expect(source).not.toContain(
      "export const fr: AuthUiMessages = {\n  ...en",
    );
    const en = explicitKeys(source, "en");
    const fr = explicitKeys(source, "fr");
    expect([...fr].sort()).toEqual([...en].sort());
  });
});
