export function abcTuneStartOffsets(abcSource: string): number[] {
  const offsets = [...abcSource.matchAll(/^X:/gmu)].map((match) => match.index);
  return offsets.length ? offsets : [0];
}
