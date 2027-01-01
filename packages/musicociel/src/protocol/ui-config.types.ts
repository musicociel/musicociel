export interface UiLibraries {
  /** URL of the library index JSON document. */
  index: string;
  /** Base URL used to resolve individual library names. */
  base: string;
}

export interface UiSessions {
  /** Live-session endpoint URLs available to the client. */
  urls: string[];
}

export interface UiFeatures {
  account: boolean;
  sessions: false | UiSessions;
  localFiles: boolean;
  browserLibraries: boolean;
  localSessions: boolean;
}

export interface UiConfig {
  /** Whether this app instance is served by the Musicociel server or as static files. */
  deployment: "server" | "static";
  libraries: UiLibraries;
  features: UiFeatures;
}

export interface UiConfigOverride {
  libraries?: UiLibraries;
  features?: {
    account?: boolean;
    sessions?: false | UiSessions;
    localFiles?: boolean;
    browserLibraries?: boolean;
    localSessions?: boolean;
  };
}

export interface DisabledUiFeatureOverride {
  account?: false;
  sessions?: false;
  localFiles?: false;
  browserLibraries?: false;
  localSessions?: false;
}

/** Inline server override disabling selected UI features. */
export interface ServerUiOverride {
  features?: DisabledUiFeatureOverride;
}

/** Standalone UI override file accepted by static publication. */
export interface PublishUiOverride {
  libraries?: UiLibraries;
  features?: DisabledUiFeatureOverride;
}
