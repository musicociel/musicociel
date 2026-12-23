export function capoFromInput(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const capo = Number(value);
  return Number.isInteger(capo) && capo >= -11 && capo <= 11 ? capo : undefined;
}
