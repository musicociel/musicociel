export type ProjectorTitleMode = "off" | "start" | "header";

export type ProjectorBackground =
  | { kind: "none" }
  | { kind: "library"; library: string; path: string }
  | { kind: "local" };

export interface ProjectorSettings {
  title: ProjectorTitleMode;
  background: ProjectorBackground;
  dim: number;
}

export const DEFAULT_PROJECTOR_SETTINGS: ProjectorSettings = {
  title: "off",
  background: { kind: "none" },
  dim: 0.4,
};

export interface ObsOptions {
  layout: "lower" | "full";
  size: number;
  align: "center" | "left";
  color: string;
  outline: boolean;
  chords: boolean;
  status: boolean;
}

export const DEFAULT_OBS_OPTIONS: ObsOptions = {
  layout: "lower",
  size: 48,
  align: "center",
  color: "#ffffff",
  outline: true,
  chords: false,
  status: true,
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseProjectorSettings(value: unknown): ProjectorSettings {
  let input: unknown = value;
  if (typeof value === "string") {
    try {
      input = JSON.parse(value);
    } catch {
      input = undefined;
    }
  }
  const settings = record(input);
  const background = record(settings?.background);
  const title =
    settings?.title === "start" || settings?.title === "header"
      ? settings.title
      : "off";
  const parsedBackground: ProjectorBackground =
    background?.kind === "library" &&
    typeof background.library === "string" &&
    background.library.trim() &&
    typeof background.path === "string" &&
    background.path.trim()
      ? {
          kind: "library",
          library: background.library,
          path: background.path,
        }
      : background?.kind === "local"
        ? { kind: "local" }
        : { kind: "none" };
  const dim =
    typeof settings?.dim === "number" &&
    Number.isFinite(settings.dim) &&
    settings.dim >= 0 &&
    settings.dim <= 0.8
      ? settings.dim
      : DEFAULT_PROJECTOR_SETTINGS.dim;
  return { title, background: parsedBackground, dim };
}

export function parseObsOptions(params: URLSearchParams | string): ObsOptions {
  const search =
    typeof params === "string" ? new URLSearchParams(params) : params;
  const layout = search.get("layout");
  const align = search.get("align");
  const color = search.get("color") ?? "";
  const parsedSize = Number(search.get("size"));
  return {
    layout: layout === "full" ? "full" : "lower",
    size:
      Number.isInteger(parsedSize) && parsedSize >= 12 && parsedSize <= 900
        ? parsedSize
        : DEFAULT_OBS_OPTIONS.size,
    align: align === "left" ? "left" : "center",
    color: /^#[\da-f]{6}$/iu.test(color)
      ? color.toLowerCase()
      : DEFAULT_OBS_OPTIONS.color,
    outline: search.get("outline") === "0" ? false : true,
    chords: search.get("chords") === "1",
    status: search.get("status") !== "0",
  };
}
