import {
  chordNameStyleFromStorage,
  notationForChordNameStyle,
  transposeSongKey,
  type ChordNameStyle,
} from "./song-layout.js";

const storageKey = "musicociel.chordNames";

export function storedChordNameStyle(): ChordNameStyle {
  return chordNameStyleFromStorage(
    globalThis.localStorage?.getItem(storageKey) ?? null,
  );
}

export function storeChordNameStyle(style: ChordNameStyle): void {
  localStorage.setItem(storageKey, style);
}

export function formatSongKey(
  key: string,
  style: ChordNameStyle = storedChordNameStyle(),
): string {
  return transposeSongKey(key, 0, 0, notationForChordNameStyle(style)) ?? key;
}
