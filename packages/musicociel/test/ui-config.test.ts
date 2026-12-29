import { describe, expect, it } from "vitest";
import {
  mergeStaticUiConfig,
  mergeUiConfig,
  parseUiConfigJson,
  STATIC_UI_CONFIG,
  type UiConfig,
} from "../src/protocol/ui-config.js";
import {
  parsePublishUiOverride,
  parseServerUiOverride,
} from "../src/server/ui-yaml.js";

const serverConfig: UiConfig = {
  libraries: { index: "/api/libraries", base: "/api/libraries/" },
  features: {
    account: true,
    sessions: { urls: ["http://localhost:8080"] },
    localFiles: true,
    browserLibraries: true,
    localSessions: true,
  },
};

describe("ui configuration", () => {
  it("validates full JSON configs and both session feature forms", () => {
    expect(parseUiConfigJson(JSON.stringify(STATIC_UI_CONFIG))).toEqual(
      STATIC_UI_CONFIG,
    );
    expect(
      parseUiConfigJson(
        JSON.stringify({
          ...serverConfig,
          features: { ...serverConfig.features, sessions: { urls: [] } },
        }),
      ),
    ).toEqual({
      ...serverConfig,
      features: { ...serverConfig.features, sessions: { urls: [] } },
    });
  });

  it("rejects malformed and incomplete JSON configs", () => {
    expect(() => parseUiConfigJson("not json")).toThrow(/Invalid ui\.json/u);
    expect(() =>
      parseUiConfigJson(
        JSON.stringify({
          libraries: {
            index: "/api/libraries",
            base: "/api/libraries/",
            extra: true,
          },
          features: serverConfig.features,
        }),
      ),
    ).toThrow(/schema validation/u);
    expect(() =>
      parseUiConfigJson(
        JSON.stringify({
          libraries: serverConfig.libraries,
          features: { account: false, sessions: false },
        }),
      ),
    ).toThrow(/schema validation/u);
  });

  it("only disables server features and preserves generated libraries", () => {
    expect(
      mergeUiConfig(serverConfig, {
        libraries: { index: "attacker", base: "attacker" },
        features: {
          account: false,
          sessions: false,
          localFiles: false,
          browserLibraries: false,
          localSessions: false,
        },
      }),
    ).toEqual({
      ...serverConfig,
      features: {
        account: false,
        sessions: false,
        localFiles: false,
        browserLibraries: false,
        localSessions: false,
      },
    });
    expect(
      mergeUiConfig(serverConfig, {
        features: {
          account: true,
          sessions: { urls: ["http://override.test"] },
        },
      }),
    ).toEqual(serverConfig);
    expect(() =>
      parseServerUiOverride("libraries:\n  index: /other\n  base: /other/\n"),
    ).toThrow(/schema validation/u);
    expect(() => parseServerUiOverride("features:\n  account: true\n")).toThrow(
      /schema validation/u,
    );
    expect(
      parseServerUiOverride(
        "features:\n  account: false\n  localFiles: false\n  browserLibraries: false\n",
      ),
    ).toEqual({
      features: {
        account: false,
        localFiles: false,
        browserLibraries: false,
      },
    });
  });

  it("lets static publication override library URLs and disable local features, but never enable server features", () => {
    const override = parsePublishUiOverride(
      "libraries:\n  index: ./catalog.json\n  base: ./songs/\nfeatures:\n  browserLibraries: false\n",
    );
    expect(mergeStaticUiConfig(override)).toEqual({
      libraries: { index: "./catalog.json", base: "./songs/" },
      features: {
        account: false,
        sessions: false,
        localFiles: true,
        browserLibraries: false,
        localSessions: true,
      },
    });
    expect(() =>
      parsePublishUiOverride("features:\n  sessions:\n    urls: []\n"),
    ).toThrow(/schema validation/u);
    expect(() =>
      mergeStaticUiConfig({
        features: { account: true },
      }),
    ).toThrow(/cannot enable/u);
  });
});
