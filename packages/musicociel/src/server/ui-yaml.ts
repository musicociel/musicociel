import { parse as parseYaml } from "@musicociel/plain-yaml";
import { validatePublishUiOverride } from "../protocol/ui-config.js";
import type { PublishUiOverride } from "../protocol/ui-config.js";

export function parsePublishUiOverride(text: string): PublishUiOverride {
  return validatePublishUiOverride(parseYaml(text));
}
