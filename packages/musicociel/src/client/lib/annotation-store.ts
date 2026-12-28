import { normalizeRepositoryPath } from "@musicociel/repository";
import {
  createNotesArrangement,
  formatLibraryReference,
} from "@musicociel/format";
import { inlineNotesPath, songNotesPath } from "../../core/annotations.js";
import { authHeaders, libraryFileUrl, loadApiConfig } from "./api.js";
import {
  BROWSER_LOCAL_LIBRARY_ID,
  isLocalLibraryId,
  localRepositories,
} from "./local-repositories.js";

export type NotesTarget = { library: string; path: string } | { key: string };

export type NotesLayer = "personal" | "group";

export interface NotesFileRef {
  library: string;
  path: string;
  layer: NotesLayer;
  writable: boolean;
  head?: string;
}

export interface NotesFile extends NotesFileRef {
  text: string;
}

export interface NotesDestination {
  /** Undefined for the personal library. */
  library?: string;
  name: string;
}

export function notesPath(target: NotesTarget): string {
  return normalizeRepositoryPath(
    "key" in target
      ? inlineNotesPath(target.key)
      : songNotesPath(target.library, target.path),
  );
}

async function serverAvailable() {
  try {
    const config = await loadApiConfig();
    return config.features.account ? config : undefined;
  } catch {
    return undefined;
  }
}

async function serverFiles(
  target: NotesTarget,
  userId = "",
): Promise<NotesFile[]> {
  const cacheKey = `musicociel-notes:${userId}:${notesPath(target)}`;
  const query = new URLSearchParams(
    "key" in target ? { key: target.key } : { ...target },
  );
  let files: (Omit<NotesFile, "layer"> & { personal: boolean })[];
  try {
    const response = await fetch(`/api/notes?${query}`, { cache: "no-store" });
    if (!response.ok) return [];
    files = await response.json();
    if (files.length) localStorage.setItem(cacheKey, JSON.stringify(files));
    else localStorage.removeItem(cacheKey);
  } catch {
    files = JSON.parse(localStorage.getItem(cacheKey) ?? "[]");
  }
  return files.map(({ personal, ...file }) => ({
    ...file,
    layer: personal ? "personal" : "group",
  }));
}

export async function loadNotes(target: NotesTarget): Promise<NotesFile[]> {
  const path = notesPath(target);
  await localRepositories.init();
  const local = await Promise.all(
    localRepositories
      .listDescriptors({ browserLibraries: true, localFiles: true })
      .filter(
        ({ id, permissionNeeded }) =>
          !permissionNeeded &&
          (id === BROWSER_LOCAL_LIBRARY_ID ||
            (!("key" in target) && id.startsWith("local:folder:"))),
      )
      .map(async ({ id, backend }): Promise<NotesFile[]> => {
        try {
          if (!(await backend.exists(path))) return [];
          return [
            {
              library: id,
              path,
              layer: id === BROWSER_LOCAL_LIBRARY_ID ? "personal" : "group",
              writable: backend.access === "write",
              text: await backend.readText(path),
            },
          ];
        } catch {
          return [];
        }
      }),
  );
  const server = await serverAvailable();
  const remote = server ? await serverFiles(target, server.user?.id) : [];
  return [...remote, ...local.flat()];
}

export async function groupDestinations(): Promise<NotesDestination[]> {
  await localRepositories.init();
  const folders = localRepositories
    .listDescriptors({ browserLibraries: true, localFiles: true })
    .filter(
      ({ id, backend }) =>
        id.startsWith("local:folder:") && backend.access === "write",
    )
    .map(({ id, name }) => ({ library: id, name }));
  if (!(await serverAvailable())) return folders;
  try {
    const response = await fetch("/api/libraries", { cache: "no-store" });
    if (!response.ok) return folders;
    const libraries: { name: string; rights: { editor: boolean } }[] =
      await response.json();
    return [
      ...libraries
        .filter(({ rights }) => rights.editor)
        .map(({ name }) => ({ library: name, name })),
      ...folders,
    ];
  } catch {
    return folders;
  }
}

async function personalLibrary(): Promise<string> {
  if ((await serverAvailable())?.user) {
    try {
      const response = await fetch("/api/libraries/personal", {
        method: "POST",
      });
      if (response.ok)
        return ((await response.json()) as { name: string }).name;
    } catch {
      return BROWSER_LOCAL_LIBRARY_ID;
    }
  }
  return BROWSER_LOCAL_LIBRARY_ID;
}

export async function newNotesFile(
  target: NotesTarget,
  library?: string,
): Promise<NotesFileRef> {
  return {
    library: library ?? (await personalLibrary()),
    path: notesPath(target),
    layer: library ? "group" : "personal",
    writable: true,
  };
}

export async function updateNotesFile(
  target: NotesTarget,
  file: NotesFileRef,
  change: (text: string) => string,
): Promise<void> {
  const initial = () =>
    createNotesArrangement(
      "key" in target
        ? undefined
        : formatLibraryReference(target.library, target.path),
    );
  if (isLocalLibraryId(file.library)) {
    await localRepositories.init();
    const backend = localRepositories.get(file.library);
    if (!backend || backend.access !== "write") throw new Error("forbidden");
    const text = (await backend.exists(file.path))
      ? await backend.readText(file.path)
      : initial();
    await backend.write([{ path: file.path, content: change(text) }]);
    return;
  }
  // A concurrent change of the library makes the first write fail.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = (await serverFiles(target)).find(
      (candidate) => candidate.library === file.library,
    );
    const response = await fetch(libraryFileUrl(file.library, file.path), {
      method: "PUT",
      headers: authHeaders({
        "Content-Type": "text/plain; charset=utf-8",
        ...(current?.head ? { "X-Base-Commit": current.head } : {}),
      }),
      body: change(current?.text ?? initial()),
    });
    if (response.ok) return;
    if (response.status !== 409) break;
  }
  throw new Error("Could not save the note");
}
