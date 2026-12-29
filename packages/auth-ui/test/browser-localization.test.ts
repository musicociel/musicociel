import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "svelte/compiler";
import { describe, expect, it } from "vitest";

const browserDir = join(import.meta.dirname, "../src/browser");
const userFacingAttributes = new Set([
  "aria-label",
  "placeholder",
  "title",
  "alt",
]);

interface AstText {
  type: "Text";
  data: string;
  start: number;
}

interface AstAttribute {
  type: "Attribute";
  name: string;
  value: unknown;
}

function containsLetters(value: string): boolean {
  return /\p{L}/u.test(value);
}

function hardcodedLiterals(file: string): string[] {
  const source = readFileSync(join(browserDir, file), "utf8");
  const ast = parse(source, { modern: true }) as unknown as {
    fragment: unknown;
  };
  const hits: string[] = [];

  const lineOf = (node: AstText): number =>
    source.slice(0, node.start).split("\n").length;

  const walk = (value: unknown, inUserFacingAttribute = false): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, inUserFacingAttribute);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as { type?: string };
    if (node.type === "Text") {
      const text = value as AstText;
      if (containsLetters(text.data)) {
        hits.push(
          `${lineOf(text)}:${inUserFacingAttribute ? "attribute" : "text"}:${text.data.trim()}`,
        );
      }
      return;
    }
    if (node.type === "Attribute") {
      const attribute = value as AstAttribute;
      if (userFacingAttributes.has(attribute.name)) {
        walk(attribute.value, true);
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (
        key === "start" ||
        key === "end" ||
        key === "loc" ||
        key === "name_loc" ||
        key === "metadata"
      )
        continue;
      walk(child, inUserFacingAttribute);
    }
  };

  walk(ast.fragment);
  return hits;
}

describe("auth-ui browser localization", () => {
  it("has no hard-coded user-facing template text", () => {
    const failures = readdirSync(browserDir)
      .filter((file) => file.endsWith(".svelte"))
      .map((file) => [file, hardcodedLiterals(file)] as const)
      .filter(([, hits]) => hits.length > 0);
    expect(failures).toEqual([]);
  });
});
