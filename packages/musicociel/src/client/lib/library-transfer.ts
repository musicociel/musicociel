import {
  isSetlist,
  parseSetlist,
  resolveReference,
  resolveSetlistReference,
  updateEntry,
} from "@musicociel/format";
import { resolveArrangement } from "../../core/index.js";
import { clientArrangementIO } from "./arrangement.js";
import {
  normalizeRepositoryPath,
  saveFileToDisk,
} from "@musicociel/repository";
import {
  hasLibraryRight,
  libraryFileUrl,
  loadApiConfig,
  loadLibraries,
  putNewLibraryFile,
} from "./api.js";
import { buildInlineSessionEntry } from "./current-list.js";
import { isLocalLibraryId, localRepositories } from "./local-repositories.js";
import { repositories } from "./repositories.js";

export interface WritableLibraryTarget {
  id: string;
  label: string;
  isLocal: boolean;
}

export type CopyFileStatus = "copied" | "exists" | "forbidden" | "error";

export interface CopyFileResult {
  status: CopyFileStatus;
  copiedReferences?: number;
}

export function extractSetlistReferencedPaths(
  setlistPath: string,
  setlistText: string,
): string[] {
  try {
    const parsed = parseSetlist(setlistText);
    const paths = new Set<string>();
    for (const entry of parsed.entries) {
      if (!entry.extends) continue;
      try {
        const resolved = normalizeRepositoryPath(
          resolveReference(setlistPath, entry.extends),
        );
        paths.add(resolved);
      } catch {
        // Skip invalid or external references.
      }
    }
    return [...paths];
  } catch {
    return [];
  }
}

/**
 * Expands the same-library files a `.musicociel` file depends on: setlist
 * entry targets, arrangement `extends` chains, resolved leaf songs and
 * arrangement-owned audio tracks. `lib://` references to other libraries are
 * preserved as references rather than vendored.
 */
export async function extractDeepReferencedPaths(
  library: string,
  path: string,
  text: string,
  read: (library: string, path: string) => Promise<string>,
): Promise<string[]> {
  const paths = new Set<string>();
  const visited = new Set<string>();
  const io = clientArrangementIO({ readFile: read });

  async function addArrangement(arrPath: string, arrText: string) {
    if (visited.has(arrPath)) return;
    visited.add(arrPath);
    const resolution = await resolveArrangement(
      { library, path: arrPath },
      arrText,
      io,
    );
    if (!resolution.ok) return;
    for (const node of resolution.value.chain) {
      if (node.ref.library !== library) continue;
      if (node.ref.path !== arrPath) paths.add(node.ref.path);
      for (const track of node.arrangement.tracks ?? []) {
        try {
          paths.add(resolveReference(node.ref.path, track.file));
        } catch {
          // Skip invalid track references.
        }
      }
    }
    const song = resolution.value.song;
    if (song.kind === "file" && song.ref.library === library) {
      paths.add(song.ref.path);
    }
  }

  try {
    const setlist = parseSetlist(text);
    for (const entry of setlist.entries) {
      if (!entry.extends) continue;
      try {
        const target = resolveSetlistReference(library, path, entry.extends);
        if (target.library !== library) continue;
        paths.add(target.path);
        if (/\.musicociel$/iu.test(target.path)) {
          const targetText = await read(target.library, target.path).catch(
            () => undefined,
          );
          if (targetText !== undefined && !isSetlist(targetText)) {
            await addArrangement(target.path, targetText);
          }
        }
      } catch {
        // Skip invalid references.
      }
    }
    return [...paths];
  } catch {
    // Not a setlist: treat it as an arrangement.
  }
  await addArrangement(path, text);
  return [...paths];
}

export async function listWritableLibraries(options?: {
  browserLibraryLabel?: string;
}): Promise<WritableLibraryTarget[]> {
  await localRepositories.init();
  const [config, libraryResult] = await Promise.all([
    loadApiConfig().catch(() => undefined),
    loadLibraries().catch(() => ({ libraries: [], reachable: false })),
  ]);
  const targets: WritableLibraryTarget[] = [];

  if (libraryResult.reachable) {
    for (const library of libraryResult.libraries) {
      const canEdit = Boolean(
        config?.superuser ||
        library.rights?.edit ||
        hasLibraryRight(config?.rights.libraries, library.name, "editor"),
      );
      if (canEdit) {
        targets.push({
          id: library.name,
          label: library.name,
          isLocal: false,
        });
      }
    }
  }

  const localDescriptors = localRepositories.listDescriptors({
    browserLibraries: config?.features.browserLibraries ?? true,
    localFiles: config?.features.localFiles ?? true,
    browserLibraryLabel: options?.browserLibraryLabel,
  });
  for (const descriptor of localDescriptors) {
    if (!descriptor.canEdit || descriptor.kind === "local-files") continue;
    targets.push({
      id: descriptor.id,
      label: descriptor.name,
      isLocal: true,
    });
  }

  return targets;
}

export async function readLibraryFileBytes(
  library: string,
  path: string,
  fetcher: typeof fetch = fetch,
): Promise<Uint8Array> {
  const backend = await repositories.get(library, { fetcher });
  if (!backend) throw new Error(`Library not found: ${library}`);
  return await backend.read(path);
}

async function serverLibraryHead(
  library: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const result = await loadLibraries(fetcher);
  const head = result.libraries.find((item) => item.name === library)?.head;
  if (!head) throw new Error(`Could not resolve head for ${library}`);
  return head;
}

export async function writeLibraryFileBytes(
  targetLibrary: string,
  rawPath: string,
  bytes: Uint8Array,
  options?: { overwrite?: boolean; fetcher?: typeof fetch },
): Promise<CopyFileStatus> {
  const path = normalizeRepositoryPath(rawPath);
  const overwrite = options?.overwrite ?? false;
  const fetcher = options?.fetcher ?? fetch;

  if (isLocalLibraryId(targetLibrary)) {
    await localRepositories.init();
    const backend = localRepositories.get(targetLibrary);
    if (!backend || backend.access !== "write") return "forbidden";
    if (!overwrite && (await backend.exists(path))) return "exists";
    await backend.write([{ path, content: bytes }]);
    return "copied";
  }

  try {
    const baseCommit = await serverLibraryHead(targetLibrary, fetcher);
    const body = new TextDecoder().decode(bytes);
    const init = {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Base-Commit": baseCommit,
      },
      body,
    };
    let response: Response;
    if (overwrite) {
      response = await fetcher(libraryFileUrl(targetLibrary, path), {
        ...init,
        method: "PUT",
      });
    } else {
      const result = await putNewLibraryFile(
        targetLibrary,
        path,
        init,
        fetcher,
      );
      if (result.exists) return "exists";
      response = result.response;
    }
    if (response.status === 403) return "forbidden";
    if (!response.ok) return "error";
    return "copied";
  } catch {
    return "error";
  }
}

export async function copyFileToLibrary(options: {
  sourceLibrary: string;
  sourcePath: string;
  targetLibrary: string;
  targetPath: string;
  overwrite?: boolean;
  includeReferences?: boolean;
  /** Written to the target instead of the source file's content. */
  content?: Uint8Array;
  fetcher?: typeof fetch;
}): Promise<CopyFileResult> {
  const fetcher = options.fetcher ?? fetch;
  const bytes =
    options.content ??
    (await readLibraryFileBytes(
      options.sourceLibrary,
      options.sourcePath,
      fetcher,
    ));
  const status = await writeLibraryFileBytes(
    options.targetLibrary,
    options.targetPath,
    bytes,
    { overwrite: options.overwrite, fetcher },
  );
  if (status !== "copied") return { status };

  let copiedReferences = 0;
  if (
    options.includeReferences &&
    options.sourcePath.toLowerCase().endsWith(".musicociel")
  ) {
    const text = new TextDecoder().decode(bytes);
    const refs = await extractDeepReferencedPaths(
      options.sourceLibrary,
      options.sourcePath,
      text,
      async (lib, file) =>
        new TextDecoder().decode(
          await readLibraryFileBytes(lib, file, fetcher),
        ),
    );
    for (const refPath of refs) {
      try {
        const refBytes = await readLibraryFileBytes(
          options.sourceLibrary,
          refPath,
          fetcher,
        );
        const refStatus = await writeLibraryFileBytes(
          options.targetLibrary,
          refPath,
          refBytes,
          { overwrite: options.overwrite, fetcher },
        );
        if (refStatus === "copied") copiedReferences += 1;
      } catch {
        // Skip missing referenced files rather than failing the whole copy.
      }
    }
  }
  return { status: "copied", copiedReferences };
}

export async function inlineSetlistSongs(
  library: string,
  path: string,
  text: string,
  read: (library: string, path: string) => Promise<string> = async (
    source,
    file,
  ) => new TextDecoder().decode(await readLibraryFileBytes(source, file)),
): Promise<{ text: string; missing: number }> {
  let result = text;
  let missing = 0;
  for (const entry of parseSetlist(text).entries) {
    if (!entry.extends) continue;
    if (entry.leadsheet) {
      result = updateEntry(result, entry.id, { extends: undefined });
      continue;
    }
    try {
      const target = resolveSetlistReference(library, path, entry.extends);
      const inline = await buildInlineSessionEntry(
        entry.id,
        { ...target, title: entry.title },
        read,
      );
      result = updateEntry(result, entry.id, {
        extends: undefined,
        leadsheet: inline.leadsheet,
        ...(inline.title ? { title: inline.title } : {}),
      });
    } catch {
      missing += 1;
    }
  }
  return { text: result, missing };
}

export async function downloadLibraryFile(
  library: string,
  path: string,
  fetcher: typeof fetch = fetch,
): Promise<"saved" | "downloaded" | "cancelled"> {
  const bytes = await readLibraryFileBytes(library, path, fetcher);
  const suggestedName = path.split("/").at(-1) ?? path;
  return await saveFileToDisk(suggestedName, bytes);
}

export async function importFilesIntoLibrary(
  targetLibrary: string,
  files: Iterable<File>,
  options?: { overwrite?: boolean; fetcher?: typeof fetch },
): Promise<{ imported: number; failed: number }> {
  let imported = 0;
  let failed = 0;
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const status = await writeLibraryFileBytes(
      targetLibrary,
      file.name,
      bytes,
      {
        overwrite: options?.overwrite ?? false,
        fetcher: options?.fetcher,
      },
    );
    if (status === "copied") imported += 1;
    else failed += 1;
  }
  return { imported, failed };
}
