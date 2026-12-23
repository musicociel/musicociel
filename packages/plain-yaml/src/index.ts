import { Ajv } from "ajv";
import type { AnySchema } from "ajv";
import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  stringify as yamlStringify,
} from "yaml";
import type { Document, Node, SchemaOptions } from "yaml";

const ajv = new Ajv({ allErrors: true, strict: false });

export class PlainYamlError extends Error {
  constructor(
    message: string,
    readonly line?: number,
    readonly column?: number,
  ) {
    super(message);
    this.name = "PlainYamlError";
  }
}

function validateNode(node: Node | null | undefined, source: string): void {
  if (!node) return;
  if (isAlias(node))
    throw new PlainYamlError(
      "YAML aliases are not supported",
      node.range ? lineOf(source, node.range[0]) : undefined,
      node.range ? columnOf(source, node.range[0]) : undefined,
    );
  if ((isMap(node) || isSeq(node) || isScalar(node)) && node.anchor) {
    throw new PlainYamlError(
      "YAML anchors are not supported",
      node.range ? lineOf(source, node.range[0]) : undefined,
      node.range ? columnOf(source, node.range[0]) : undefined,
    );
  }
  if (
    (isMap(node) || isSeq(node) || isScalar(node)) &&
    node.tag &&
    !node.tag.startsWith("tag:yaml.org,2002:")
  ) {
    throw new PlainYamlError(
      `Custom YAML tag ${node.tag} is not supported`,
      node.range ? lineOf(source, node.range[0]) : undefined,
      node.range ? columnOf(source, node.range[0]) : undefined,
    );
  }
  if (isMap(node))
    for (const item of node.items)
      if (isPair(item)) {
        validateNode(item.key as Node, source);
        validateNode(item.value as Node, source);
      }
  if (isSeq(node))
    for (const item of node.items) validateNode(item as Node, source);
}

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split(/\r\n|\r|\n/).length;
}

function columnOf(text: string, offset: number): number {
  const last = Math.max(
    text.lastIndexOf("\n", offset - 1),
    text.lastIndexOf("\r", offset - 1),
  );
  return offset - last;
}

export function document(text: string): Document {
  const doc = parseDocument(text, {
    version: "1.2",
    schema: "core",
    uniqueKeys: true,
    prettyErrors: true,
  } as SchemaOptions);
  const issue = doc.errors[0];
  if (issue) {
    const pos = issue.linePos?.[0];
    throw new PlainYamlError(issue.message, pos?.line, pos?.col);
  }
  validateNode(doc.contents, text);
  return doc;
}

export function parse<T = unknown>(
  text: string,
  schema?: { parse(value: unknown): T } | ((value: unknown) => T) | AnySchema,
): T {
  const value: unknown = document(text).toJS();
  if (schema === undefined) return value as T;
  if (typeof schema === "function") return schema(value);
  if (
    typeof schema === "object" &&
    "parse" in schema &&
    typeof schema.parse === "function"
  )
    return schema.parse(value);
  const validate = ajv.compile(schema as AnySchema);
  if (!validate(value)) {
    const message = ajv.errorsText(validate.errors, { separator: "; " });
    throw new PlainYamlError(`YAML schema validation failed: ${message}`);
  }
  return value as T;
}

export function edit(text: string, change: (doc: Document) => void): string {
  const doc = document(text);
  change(doc);
  return doc.toString();
}

export function stringify(value: unknown): string {
  return yamlStringify(value, {
    schema: "core",
    aliasDuplicateObjects: false,
  });
}
