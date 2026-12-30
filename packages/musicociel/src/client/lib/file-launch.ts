import { isSetlist, parseArrangement, parseSetlist } from "@musicociel/format";
import { parse as parseYaml } from "@musicociel/plain-yaml";
import type { FsFileHandle } from "@musicociel/repository";
import {
  OPENED_FILES_LIBRARY_ID,
  localRepositories,
  type LocalRepositoryManager,
} from "#lib/local-repositories";

export interface LaunchParamsLike {
  readonly files?: readonly FsFileHandle[];
}

export interface LaunchQueueLike {
  setConsumer(
    consumer: (launchParams: LaunchParamsLike) => void | Promise<void>,
  ): void;
}

export type LaunchedFileKind =
  | { kind: "song" }
  | { kind: "setlist" }
  | {
      kind: "arrangement";
      leadsheet?: string;
      trackPaths: string[];
    }
  | { kind: "unknown-musicociel"; declaredType?: string };

export interface LaunchNavigationTarget {
  library: string;
  path: string;
  classification: LaunchedFileKind;
  openedInMountedFolder: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractArrangementTrackPaths(raw: Record<string, unknown>): string[] {
  const tracks = raw.tracks;
  if (!Array.isArray(tracks)) return [];
  const paths: string[] = [];
  for (const track of tracks) {
    if (!isRecord(track)) continue;
    if (typeof track.file === "string" && track.file.trim()) {
      paths.push(track.file.trim());
    } else if (typeof track.path === "string" && track.path.trim()) {
      paths.push(track.path.trim());
    }
  }
  return paths;
}

export function classifyLaunchedFile(
  path: string,
  text: string,
): LaunchedFileKind {
  if (/\.musicociel$/iu.test(path)) {
    if (isSetlist(text)) {
      try {
        parseSetlist(text);
        return { kind: "setlist" };
      } catch {
        // Fall through to YAML inspection below.
      }
    }
    try {
      const arrangement = parseArrangement(text);
      return {
        kind: "arrangement",
        ...(arrangement.leadsheet ? { leadsheet: arrangement.leadsheet } : {}),
        trackPaths: (arrangement.tracks ?? [])
          .map((track) => track.file)
          .filter((file): file is string => typeof file === "string"),
      };
    } catch {
      // Fall through to loose YAML inspection for draft/partial files.
    }
    try {
      const parsed = parseYaml(text);
      if (isRecord(parsed)) {
        const declaredType =
          typeof parsed.type === "string"
            ? parsed.type.trim().toLowerCase()
            : undefined;
        if (declaredType === "arrangement") {
          const leadsheet =
            typeof parsed.leadsheet === "string" && parsed.leadsheet.trim()
              ? parsed.leadsheet.trim()
              : undefined;
          return {
            kind: "arrangement",
            ...(leadsheet ? { leadsheet } : {}),
            trackPaths: extractArrangementTrackPaths(parsed),
          };
        }
        if (declaredType === "setlist") {
          return { kind: "setlist" };
        }
        return {
          kind: "unknown-musicociel",
          ...(declaredType ? { declaredType } : {}),
        };
      }
    } catch {
      // Fall through to unknown-musicociel when YAML cannot be parsed.
    }
    return { kind: "unknown-musicociel" };
  }
  return { kind: "song" };
}

export async function handleLaunchedFiles(
  handles: readonly FsFileHandle[],
  manager: LocalRepositoryManager = localRepositories,
): Promise<LaunchNavigationTarget | undefined> {
  const fileHandles = handles.filter(
    (handle): handle is FsFileHandle => handle?.kind === "file",
  );
  if (fileHandles.length === 0) return undefined;
  await manager.init();
  const opened = await manager.openFileHandles(fileHandles);
  const first = opened[0];
  if (!first) return undefined;
  const backend = manager.get(first.library);
  const text = backend ? await backend.readText(first.path) : "";
  return {
    library: first.library,
    path: first.path,
    classification: classifyLaunchedFile(first.path, text),
    openedInMountedFolder: first.library !== OPENED_FILES_LIBRARY_ID,
  };
}

export function installLaunchQueueConsumer(
  onTarget: (target: LaunchNavigationTarget) => void | Promise<void>,
  options?: {
    launchQueue?: LaunchQueueLike;
    manager?: LocalRepositoryManager;
    isEnabled?: () => boolean | Promise<boolean>;
    onError?: (error: unknown) => void;
  },
): boolean {
  const queue =
    options?.launchQueue ??
    (globalThis as unknown as { launchQueue?: LaunchQueueLike }).launchQueue;
  if (!queue || typeof queue.setConsumer !== "function") return false;
  queue.setConsumer(async (launchParams) => {
    const files = launchParams?.files;
    if (!files || files.length === 0) return;
    try {
      if (options?.isEnabled && !(await options.isEnabled())) return;
      const target = await handleLaunchedFiles(files, options?.manager);
      if (target) await onTarget(target);
    } catch (error) {
      if (!options?.onError) throw error;
      options.onError(error);
    }
  });
  return true;
}
