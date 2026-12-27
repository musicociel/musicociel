import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { apiErrorMessage } from "../src/client/lib/api-errors.js";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));

describe("API error messages", () => {
  it("maps every literal server error code", () => {
    const files = [
      ...globSync("packages/musicociel/src/server/**/*.ts", {
        cwd: repositoryRoot,
      }),
      ...globSync("packages/auth/src/**/*.ts", { cwd: repositoryRoot }),
    ];
    const codes = new Set([
      "internal_error",
      "invalid_password",
      "invalid_username",
      "username_taken",
      ...files.flatMap((file) =>
        [
          ...readFileSync(`${repositoryRoot}/${file}`, "utf8").matchAll(
            /error:\s*"([a-z_]+)"/gu,
          ),
        ].map((match) => match[1]!),
      ),
    ]);
    const fallback = () => "__fallback__";
    const unmapped = [...codes].filter(
      (code) => apiErrorMessage(code, fallback) === "__fallback__",
    );

    expect(
      unmapped,
      `Unmapped API error codes: ${unmapped.join(", ")}`,
    ).toEqual([]);
  });

  it("uses the fallback for unknown and non-string codes", () => {
    const fallback = vi.fn(() => "Fallback message");

    expect(apiErrorMessage("unknown_code", fallback)).toBe("Fallback message");
    expect(apiErrorMessage("__proto__", fallback)).toBe("Fallback message");
    expect(apiErrorMessage("toString", fallback)).toBe("Fallback message");
    expect(apiErrorMessage(undefined, fallback)).toBe("Fallback message");
    expect(fallback).toHaveBeenCalledTimes(4);
  });
});
