import { songFormat } from "../../core/index.js";

export function ensureChordProExtension(path: string): string {
  return songFormat(path) === "chordpro" ? path : `${path}.cho`;
}

export function isEditorSaveReady(loading: boolean, loaded: boolean): boolean {
  return !loading && loaded;
}
