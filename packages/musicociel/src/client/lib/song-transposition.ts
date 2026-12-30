const transpositions = new Map<string, number>();

function keyFor(library: string, path: string): string {
  return `${library}\0${path}`;
}

export function getSongTransposition(library: string, path: string): number {
  return transpositions.get(keyFor(library, path)) ?? 0;
}

export function setSongTransposition(
  library: string,
  path: string,
  semitones: number,
): void {
  const key = keyFor(library, path);
  if (semitones === 0) transpositions.delete(key);
  else transpositions.set(key, semitones);
}
