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

export const SERVER_OVERRIDE_SCHEMA = {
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

export const PUBLISH_OVERRIDE_SCHEMA = {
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
