import { parse as parseYaml } from "@musicociel/plain-yaml";
import {
  validatePublishUiOverride,
  validateServerUiOverride,
} from "../protocol/ui-config.js";
import type {
  PublishUiOverride,
  ServerUiOverride,
} from "../protocol/ui-config.js";

export function parseServerUiOverride(text: string): ServerUiOverride {
  return validateServerUiOverride(parseYaml(text));
}

export function parsePublishUiOverride(text: string): PublishUiOverride {
  return validatePublishUiOverride(parseYaml(text));
}
