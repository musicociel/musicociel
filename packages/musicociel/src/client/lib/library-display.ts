import type { LibraryHead } from "./api.js";
import { localRepositories } from "./local-repositories.js";

/** Resolves a stable library identifier to its mutable display name. */
export function libraryDisplayName(
  id: string,
  remoteLibraries: readonly Pick<LibraryHead, "id" | "name">[] = [],
): string {
  return (
    remoteLibraries.find((library) => library.id === id)?.name ??
    localRepositories
      .listDescriptors({ browserLibraries: true, localFiles: true })
      .find((library) => library.id === id)?.name ??
    id
  );
}
