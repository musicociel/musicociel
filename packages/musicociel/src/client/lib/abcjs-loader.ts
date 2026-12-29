let abcjsPromise: Promise<typeof import("abcjs")> | undefined;

export function loadAbcjs() {
  abcjsPromise ??= import("abcjs");
  return abcjsPromise;
}
