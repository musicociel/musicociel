import { describe, expect, it } from "vitest";
import {
  applyPlaylistVoiceSettings,
  defaultPlaylistVoiceSettings,
  loadPlaylistVoiceSettings,
  savePlaylistVoiceSettings,
} from "../src/client/lib/playlist-voice-settings.js";

function voice(name: string, index = 0) {
  return { index, id: String(index + 1), name };
}

function config() {
  return {
    id: "track",
    name: "Track",
    gain: 1,
    pan: 0,
    mute: false,
    solo: false,
    offset: 0,
  };
}

describe("playlist voice settings", () => {
  it("solos selected voices in my-voice mode", () => {
    const settings = {
      ...defaultPlaylistVoiceSettings(),
      mode: "mine" as const,
      selectedVoices: ["Tenor"],
    };
    const voices = [voice("Soprano", 0), voice("Tenor", 1)];
    expect(
      applyPlaylistVoiceSettings(voices[1]!, config(), voices, settings),
    ).toMatchObject({ solo: true, mute: false });
    expect(
      applyPlaylistVoiceSettings(voices[0]!, config(), voices, settings),
    ).toMatchObject({ solo: false });
  });

  it("mutes selected voices in without-my-voice mode", () => {
    const settings = {
      ...defaultPlaylistVoiceSettings(),
      mode: "others" as const,
      selectedVoices: ["Tenor"],
    };
    const voices = [voice("Soprano", 0), voice("Tenor", 1)];
    expect(
      applyPlaylistVoiceSettings(voices[1]!, config(), voices, settings).mute,
    ).toBe(true);
    expect(
      applyPlaylistVoiceSettings(voices[0]!, config(), voices, settings).mute,
    ).toBe(false);
  });

  it("falls back to the normal mix when a song lacks the selected voice", () => {
    const settings = {
      ...defaultPlaylistVoiceSettings(),
      mode: "mine" as const,
      selectedVoices: ["Tenor"],
    };
    const voices = [voice("Soprano", 0), voice("Alto", 1)];
    const result = applyPlaylistVoiceSettings(
      voices[0]!,
      config(),
      voices,
      settings,
    );
    expect(result.solo).toBe(false);
    expect(result.mute).toBe(false);
  });

  it("applies exact per-row gain, mute, and solo settings", () => {
    const settings = {
      ...defaultPlaylistVoiceSettings(),
      voices: {
        Tenor: { gain: 0.4, mute: true, solo: true },
      },
    };
    const voices = [voice("Tenor", 0), voice("Tenor 1", 1)];
    expect(
      applyPlaylistVoiceSettings(voices[0]!, config(), voices, settings),
    ).toMatchObject({ gain: 0.4, mute: true, solo: true });
    expect(
      applyPlaylistVoiceSettings(voices[1]!, config(), voices, settings),
    ).toMatchObject({ gain: 1, mute: false, solo: false });
  });

  it("persists and sanitizes local playlist settings", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    savePlaylistVoiceSettings(
      "playlist",
      {
        mode: "others",
        selectedVoices: ["Tenor"],
        voices: { Tenor: { gain: 0.75, mute: false, solo: true } },
      },
      storage,
    );
    expect(loadPlaylistVoiceSettings("playlist", storage)).toEqual({
      mode: "others",
      selectedVoices: ["Tenor"],
      voices: { Tenor: { gain: 0.75, mute: false, solo: true } },
    });
    expect(loadPlaylistVoiceSettings("other", storage)).toEqual(
      defaultPlaylistVoiceSettings(),
    );
  });
});
