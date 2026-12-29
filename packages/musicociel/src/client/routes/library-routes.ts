import { resolve } from "$app/paths";
import { folderParam, parentFolder } from "#lib/library-files";

// Hash routes keep "%", "#" and "?" significant in path segments.
function routePath(path: string): string {
  return path.replace(/[%#?]/gu, (char) => encodeURIComponent(char));
}

export function libraryFolderHref(library: string, folder: string): string {
  return resolve("/lib/[library]/[...folder]", {
    library,
    folder: routePath(folderParam(folder)),
  });
}

export function librarySongHref(library: string, path: string): string {
  return resolve("/lib/[library]/song/[...path]", {
    library,
    path: routePath(path),
  });
}

export function librarySetlistHref(library: string, path: string): string {
  return resolve("/lib/[library]/setlist/[...path]", {
    library,
    path: routePath(path),
  });
}

export function libraryFileParentHref(library: string, path: string): string {
  return libraryFolderHref(library, parentFolder(path));
}
