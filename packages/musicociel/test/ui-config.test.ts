import { describe, expect, it, vi } from "vitest";
import {
  mergeStaticUiConfig,
  mergeUiConfig,
  parsePublishUiOverride,
  parseServerUiOverride,
  parseUiConfigLenient,
  parseUiConfigStrict,
  STATIC_UI_CONFIG,
  type UiConfig,
} from "../src/protocol/ui-config.js";

const serverConfig: UiConfig = {
  libraries: { index: "/api/libraries", base: "/api/libraries/" },
  features: { account: true, sessions: { urls: ["http://localhost:8080"] } },
};

describe("ui.yml configuration", () => {
  it("validates a full config and both session feature forms", () => {
    expect(
      parseUiConfigStrict(
        `libraries:\n  index: ./publications.json\n  base: ./publications/\nfeatures:\n  account: false\n  sessions: false\n`,
      ),
    ).toEqual(STATIC_UI_CONFIG);
    expect(
      parseUiConfigStrict(
        `libraries:\n  index: /api/libraries\n  base: /api/libraries/\nfeatures:\n  account: true\n  sessions:\n    urls: []\n`,
      ),
    ).toEqual({
      ...serverConfig,
      features: { account: true, sessions: { urls: [] } },
    });
  });

  it("rejects unknown keys strictly and warns while dropping them leniently", () => {
    const invalid = `libraries:\n  index: /api/libraries\n  base: /api/libraries/\n  extra: true\nfeatures:\n  account: false\n  sessions: false\n  title: demo\n`;
    expect(() => parseUiConfigStrict(invalid)).toThrow(/schema validation/u);
    const warn = vi.fn();
    expect(parseUiConfigLenient(invalid, warn)).toEqual({
      libraries: { index: "/api/libraries", base: "/api/libraries/" },
      features: { account: false, sessions: false },
    });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("keeps valid known values and fills omitted values from static defaults", () => {
    const warn = vi.fn();
    expect(
      parseUiConfigLenient(
        `features:\n  account: false\n  sessions:\n    urls: [https://musicociel.test]\n`,
        warn,
      ),
    ).toEqual({
      libraries: STATIC_UI_CONFIG.libraries,
      features: {
        account: false,
        sessions: { urls: ["https://musicociel.test"] },
      },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("only disables server features and preserves generated libraries", () => {
    expect(
      mergeUiConfig(serverConfig, {
        libraries: { index: "attacker", base: "attacker" },
        features: { account: false, sessions: false },
      }),
    ).toEqual({
      ...serverConfig,
      features: { account: false, sessions: false },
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
    expect(parseServerUiOverride("features:\n  account: false\n")).toEqual({
      features: { account: false },
    });
  });

  it("lets static publication override library URLs but never enable features", () => {
    const override = parsePublishUiOverride(
      "libraries:\n  index: ./catalog.json\n  base: ./songs/\n",
    );
    expect(mergeStaticUiConfig(override)).toEqual({
      libraries: { index: "./catalog.json", base: "./songs/" },
      features: { account: false, sessions: false },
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
