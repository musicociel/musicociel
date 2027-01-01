export interface MusicocielBuildInfo {
  version: string;
  commit: string;
}

export function musicocielBuildInfo(): MusicocielBuildInfo;
export function musicocielViteDefines(): Record<string, string>;
