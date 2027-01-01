import type { TrackConfig } from "@musicociel/multitrack";
import type { ScorePlaybackVoice } from "./score-playback.js";

export type PlaylistVoiceMode = "all" | "mine" | "others";

export interface PlaylistVoiceRowSettings {
  gain: number;
  mute: boolean;
  solo: boolean;
}

export interface PlaylistVoiceSettings {
  mode: PlaylistVoiceMode;
  selectedVoices: string[];
  voices: Record<string, PlaylistVoiceRowSettings>;
}

export function defaultPlaylistVoiceSettings(): PlaylistVoiceSettings {
  return { mode: "all", selectedVoices: [], voices: {} };
}

function storageKey(playlistId: string): string {
  return `musicociel.playlistVoices.${playlistId}`;
}

export function loadPlaylistVoiceSettings(
  playlistId: string,
  storage?: Pick<Storage, "getItem">,
): PlaylistVoiceSettings {
  const target =
    storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  if (!target) return defaultPlaylistVoiceSettings();
  try {
    const raw = target.getItem(storageKey(playlistId));
    if (!raw) return defaultPlaylistVoiceSettings();
    const parsed = JSON.parse(raw) as Partial<PlaylistVoiceSettings>;
    const voices: Record<string, PlaylistVoiceRowSettings> = {};
    for (const [name, value] of Object.entries(parsed.voices ?? {})) {
      if (!value || typeof value !== "object") continue;
      const row = value as Partial<PlaylistVoiceRowSettings>;
      voices[name] = {
        gain:
          typeof row.gain === "number" && Number.isFinite(row.gain)
            ? Math.max(0, Math.min(1.5, row.gain))
            : 1,
        mute: row.mute === true,
        solo: row.solo === true,
      };
    }
    return {
      mode:
        parsed.mode === "mine" || parsed.mode === "others"
          ? parsed.mode
          : "all",
      selectedVoices: Array.isArray(parsed.selectedVoices)
        ? parsed.selectedVoices.filter(
            (name): name is string => typeof name === "string" && Boolean(name),
          )
        : [],
      voices,
    };
  } catch {
    return defaultPlaylistVoiceSettings();
  }
}

export function savePlaylistVoiceSettings(
  playlistId: string,
  settings: PlaylistVoiceSettings,
  storage?: Pick<Storage, "setItem">,
): void {
  const target =
    storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  if (!target) return;
  try {
    target.setItem(storageKey(playlistId), JSON.stringify(settings));
  } catch {
    // Local playback preferences are optional.
  }
}

function selectedVoiceSet(settings: PlaylistVoiceSettings): Set<string> {
  return new Set(settings.selectedVoices);
}

export function playlistHasSelectedVoice(
  voices: readonly Pick<ScorePlaybackVoice, "name">[],
  settings: PlaylistVoiceSettings,
): boolean {
  const selected = selectedVoiceSet(settings);
  return voices.some((voice) => selected.has(voice.name));
}

export function applyPlaylistVoiceSettings(
  voice: ScorePlaybackVoice,
  config: TrackConfig,
  voices: readonly Pick<ScorePlaybackVoice, "name">[],
  settings: PlaylistVoiceSettings,
): TrackConfig {
  const row = settings.voices[voice.name];
  const selected = selectedVoiceSet(settings).has(voice.name);
  const hasSelected = playlistHasSelectedVoice(voices, settings);
  let mute = row?.mute ?? config.mute;
  let solo = row?.solo ?? config.solo;
  if (settings.mode === "mine" && hasSelected) {
    solo = selected;
    if (selected) mute = false;
  } else if (settings.mode === "others" && selected) {
    mute = true;
    solo = false;
  }
  return {
    ...config,
    gain: row?.gain ?? config.gain,
    mute,
    solo,
  };
}
