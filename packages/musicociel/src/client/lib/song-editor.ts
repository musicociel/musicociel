import { hasRecognizedSongExtension } from "../../core/index.js";

export function ensureChordProExtension(path: string): string {
  return hasRecognizedSongExtension(path) ? path : `${path}.cho`;
}

export function isEditorSaveReady(loading: boolean, loaded: boolean): boolean {
  return !loading && loaded;
}
