import {
  validatePublishUiOverride as validatePublishUiOverrideSchema,
  validateUiConfig as validateUiConfigSchema,
} from "./schema-validators.generated.js";
import { validated } from "./schema-validation.js";

import type {
  PublishUiOverride,
  UiConfig,
  UiConfigOverride,
} from "./ui-config.types.js";

export type {
  DisabledUiFeatureOverride,
  PublishUiOverride,
  ServerUiOverride,
  UiConfig,
  UiConfigOverride,
  UiFeatures,
  UiLibraries,
  UiSessions,
} from "./ui-config.types.js";

export const STATIC_UI_CONFIG: UiConfig = {
  deployment: "static",
  libraries: { index: "./publications.json", base: "./publications/" },
  features: {
    account: false,
    sessions: false,
    localFiles: true,
    browserLibraries: true,
    localSessions: true,
  },
};

export function validateUiConfig(value: unknown): UiConfig {
  return validated(value, validateUiConfigSchema, "ui.json");
}

export function validatePublishUiOverride(value: unknown): PublishUiOverride {
  return validated(value, validatePublishUiOverrideSchema, "ui.yml");
}

export function parseUiConfigJson(text: string): UiConfig {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Invalid ui.json: ${error instanceof Error ? error.message : error}`,
    );
  }
  return validateUiConfig(value);
}

export function mergeUiConfig(
  available: UiConfig,
  override: UiConfigOverride,
): UiConfig {
  return {
    deployment: available.deployment,
    libraries: available.libraries,
    features: {
      account:
        override.features?.account === false
          ? false
          : available.features.account,
      sessions:
        override.features?.sessions === false
          ? false
          : available.features.sessions,
      localFiles:
        override.features?.localFiles === false
          ? false
          : available.features.localFiles,
      browserLibraries:
        override.features?.browserLibraries === false
          ? false
          : available.features.browserLibraries,
      localSessions:
        override.features?.localSessions === false
          ? false
          : available.features.localSessions,
    },
  };
}

export function mergeStaticUiConfig(override: PublishUiOverride): UiConfig {
  if (
    (override.features?.account !== undefined &&
      override.features.account !== false) ||
    (override.features?.sessions !== undefined &&
      override.features.sessions !== false)
  )
    throw new Error("Static ui.json cannot enable server features.");
  return {
    deployment: "static",
    libraries: {
      ...STATIC_UI_CONFIG.libraries,
      ...override.libraries,
    },
    features: {
      account: false,
      sessions: false,
      localFiles:
        override.features?.localFiles === false
          ? false
          : STATIC_UI_CONFIG.features.localFiles,
      browserLibraries:
        override.features?.browserLibraries === false
          ? false
          : STATIC_UI_CONFIG.features.browserLibraries,
      localSessions:
        override.features?.localSessions === false
          ? false
          : STATIC_UI_CONFIG.features.localSessions,
    },
  };
}
