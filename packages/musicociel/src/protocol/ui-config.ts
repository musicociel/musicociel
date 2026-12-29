import {
  validatePublishUiOverride as validatePublishUiOverrideSchema,
  validateServerUiOverride as validateServerUiOverrideSchema,
  validateUiConfig as validateUiConfigSchema,
} from "./ui-validators.generated.js";

export interface UiConfig {
  libraries: { index: string; base: string };
  features: {
    account: boolean;
    sessions: false | { urls: string[] };
    localFiles: boolean;
    browserLibraries: boolean;
    localSessions: boolean;
  };
}

export interface UiConfigOverride {
  libraries?: { index: string; base: string };
  features?: {
    account?: boolean;
    sessions?: false | { urls: string[] };
    localFiles?: boolean;
    browserLibraries?: boolean;
    localSessions?: boolean;
  };
}

export const STATIC_UI_CONFIG: UiConfig = {
  libraries: { index: "./publications.json", base: "./publications/" },
  features: {
    account: false,
    sessions: false,
    localFiles: true,
    browserLibraries: true,
    localSessions: true,
  },
};

export interface ServerUiOverride {
  features?: {
    account?: false;
    sessions?: false;
    localFiles?: false;
    browserLibraries?: false;
    localSessions?: false;
  };
}

export interface PublishUiOverride {
  libraries?: UiConfig["libraries"];
  features?: {
    account?: false;
    sessions?: false;
    localFiles?: false;
    browserLibraries?: false;
    localSessions?: false;
  };
}

type SchemaValidator = ((value: unknown) => boolean) & {
  errors?: Array<{ instancePath?: string; message?: string }> | null;
};

function validationDetails(validator: SchemaValidator): string {
  return (
    validator.errors
      ?.map((error) => `${error.instancePath || "/"} ${error.message}`)
      .join("; ") ?? "invalid value"
  );
}

function validated<T>(
  value: unknown,
  validator: SchemaValidator,
  label: string,
): T {
  if (!validator(value))
    throw new Error(
      `${label} schema validation failed: ${validationDetails(validator)}`,
    );
  return value as T;
}

export function validateUiConfig(value: unknown): UiConfig {
  return validated(value, validateUiConfigSchema, "ui.json");
}

export function validateServerUiOverride(value: unknown): ServerUiOverride {
  return validated(value, validateServerUiOverrideSchema, "ui.yml");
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
