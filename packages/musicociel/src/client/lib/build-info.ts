declare const __MUSICOCIEL_VERSION__: string;
declare const __MUSICOCIEL_COMMIT__: string;

export const musicocielVersion = __MUSICOCIEL_VERSION__;
export const musicocielCommit = __MUSICOCIEL_COMMIT__;
export const musicocielShortCommit = musicocielCommit
  ? musicocielCommit.slice(0, 10)
  : "";

export const sourceRepositoryUrl = "https://github.com/musicociel/musicociel";
export const hostedAppUrl = "https://app.musicociel.fr/";
export const hostedAppOrigin = new URL(hostedAppUrl).origin;

export function isHostedAppUrl(url: string | URL): boolean {
  return new URL(url).origin === hostedAppOrigin;
}

export const licenseName = "MIT";
export const licenseUrl = `${sourceRepositoryUrl}/blob/main/LICENSE`;
export const commitUrl = musicocielCommit
  ? `${sourceRepositoryUrl}/commit/${musicocielCommit}`
  : "";

export function isExperimentalVersion(version: string): boolean {
  return version.includes("-");
}

export const experimentalBuild = isExperimentalVersion(musicocielVersion);
