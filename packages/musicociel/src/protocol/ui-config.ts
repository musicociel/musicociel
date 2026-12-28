import {
  parse as parseYaml,
  stringify as stringifyYaml,
} from "@musicociel/plain-yaml";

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

export const UI_CONFIG_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["libraries", "features"],
  properties: {
    libraries: {
      type: "object",
      additionalProperties: false,
      required: ["index", "base"],
      properties: {
        index: { type: "string" },
        base: { type: "string" },
      },
    },
    features: {
      type: "object",
      additionalProperties: false,
      required: [
        "account",
        "sessions",
        "localFiles",
        "browserLibraries",
        "localSessions",
      ],
      properties: {
        account: { type: "boolean" },
        sessions: {
          oneOf: [
            { const: false },
            {
              type: "object",
              additionalProperties: false,
              required: ["urls"],
              properties: {
                urls: {
                  type: "array",
                  items: { type: "string" },
                },
              },
            },
          ],
        },
        localFiles: { type: "boolean" },
        browserLibraries: { type: "boolean" },
        localSessions: { type: "boolean" },
      },
    },
  },
} as const;

const SERVER_OVERRIDE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    features: {
      type: "object",
      additionalProperties: false,
      properties: {
        account: { const: false },
        sessions: { const: false },
        localFiles: { const: false },
        browserLibraries: { const: false },
        localSessions: { const: false },
      },
    },
  },
} as const;

const PUBLISH_OVERRIDE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    libraries: {
      type: "object",
      additionalProperties: false,
      required: ["index", "base"],
      properties: {
        index: { type: "string" },
        base: { type: "string" },
      },
    },
    features: {
      type: "object",
      additionalProperties: false,
      properties: {
        account: { const: false },
        sessions: { const: false },
        localFiles: { const: false },
        browserLibraries: { const: false },
        localSessions: { const: false },
      },
    },
  },
} as const;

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

export function parseUiConfigStrict(text: string): UiConfig {
  return parseYaml<UiConfig>(text, UI_CONFIG_SCHEMA);
}

export function parseServerUiOverride(text: string): ServerUiOverride {
  return parseYaml<ServerUiOverride>(text, SERVER_OVERRIDE_SCHEMA);
}

export function parsePublishUiOverride(text: string): PublishUiOverride {
  return parseYaml<PublishUiOverride>(text, PUBLISH_OVERRIDE_SCHEMA);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutUnknown(
  value: unknown,
  allowed: readonly string[],
  path: string,
  warnings: string[],
): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!allowed.includes(key)) {
      warnings.push(`Ignoring unknown ui.yml key "${path}${key}".`);
      continue;
    }
    result[key] = item;
  }
  return result;
}

export function parseUiConfigLenient(
  text: string,
  warn: (message: string) => void = console.warn,
): UiConfig {
  const parsed: unknown = parseYaml(text);
  const warnings: string[] = [];
  const root = withoutUnknown(parsed, ["libraries", "features"], "", warnings);
  const rawLibraries = withoutUnknown(
    root.libraries,
    ["index", "base"],
    "libraries.",
    warnings,
  );
  const rawFeatures = withoutUnknown(
    root.features,
    ["account", "sessions", "localFiles", "browserLibraries", "localSessions"],
    "features.",
    warnings,
  );
  if (isRecord(rawFeatures.sessions)) {
    rawFeatures.sessions = withoutUnknown(
      rawFeatures.sessions,
      ["urls"],
      "features.sessions.",
      warnings,
    );
  }
  for (const warning of warnings) warn(warning);

  const config = {
    libraries: { ...STATIC_UI_CONFIG.libraries, ...rawLibraries },
    features: { ...STATIC_UI_CONFIG.features, ...rawFeatures },
  };
  if (
    isRecord(config.features.sessions) &&
    !Object.hasOwn(config.features.sessions, "urls")
  )
    config.features.sessions = { urls: [] };
  return parseYaml<UiConfig>(stringifyYaml(config), UI_CONFIG_SCHEMA);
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
    throw new Error("Static ui.yml cannot enable server features.");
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
