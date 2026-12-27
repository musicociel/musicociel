import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "svelte/compiler";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const allowedText = new Set(["Musicociel", "A–B"]);
const translatableAttributes = new Set([
  "placeholder",
  "aria-label",
  "aria-description",
  "title",
  "alt",
  "label",
]);

function lineAt(source: string, start: number): number {
  return source.slice(0, start).split("\n").length;
}

function collectStaticText(
  value: unknown,
  onText: (data: string, start: number) => void,
): void {
  if (Array.isArray(value)) {
    for (const part of value) collectStaticText(part, onText);
    return;
  }
  if (!value || typeof value !== "object") return;
  const node = value as Record<string, unknown>;
  if (node.type === "Text" && typeof node.data === "string") {
    onText(node.data, typeof node.start === "number" ? node.start : 0);
  }
}

function findViolations(file: string): string[] {
  const source = readFileSync(path.resolve(repositoryRoot, file), "utf8");
  const ast = parse(source, { modern: true });
  const violations: string[] = [];
  const seen = new WeakSet<object>();

  const report = (data: string, start: number) => {
    const text = data.trim().replace(/\s+/gu, " ");
    if (!text || !/\p{L}/u.test(text) || allowedText.has(text)) return;
    violations.push(
      `${file}:${lineAt(source, start)}: ${JSON.stringify(text)}`,
    );
  };

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;

    if (node.type === "Text" && typeof node.data === "string") {
      report(node.data, typeof node.start === "number" ? node.start : 0);
    }

    if (Array.isArray(node.attributes)) {
      for (const attribute of node.attributes) {
        if (
          !attribute ||
          typeof attribute !== "object" ||
          !("name" in attribute) ||
          typeof attribute.name !== "string" ||
          !translatableAttributes.has(attribute.name)
        ) {
          continue;
        }
        collectStaticText(attribute.value, report);
      }
    }

    for (const [key, child] of Object.entries(node)) {
      if (key !== "attributes" && key !== "metadata" && key !== "parent") {
        visit(child);
      }
    }
  };

  visit(ast.fragment);
  return violations;
}

describe("client Svelte translations", () => {
  it("does not contain untranslated text nodes or accessible labels", () => {
    const files = globSync("packages/musicociel/src/client/**/*.svelte", {
      cwd: repositoryRoot,
    })
      .filter(
        (file) =>
          !file.startsWith("packages/musicociel/src/client/lib/paraglide/"),
      )
      .sort();
    const violations = files.flatMap(findViolations);

    expect(
      violations,
      `${violations.length} untranslated Svelte text or attribute value(s):\n${violations.join("\n")}`,
    ).toEqual([]);
  });
});
