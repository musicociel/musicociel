import {
  formatEntityJson,
  mergeAdminFiles,
  scopeFileId,
  suffixedName,
} from "@musicociel/auth/server";
import { libraryScope } from "../protocol/rights.js";
import type { DisplayGroupRecord } from "./display-groups.js";

type AdminFiles = ReadonlyMap<string, string>;

interface LibraryEntity {
  id: string;
  name: string;
}

interface LinkEntity {
  grants: { scope: string }[];
  groups?: string[];
}

function entities<T>(files: AdminFiles, dir: string): [string, T][] {
  return [...files]
    .filter(([path]) => path.startsWith(`${dir}/`))
    .map(([path, raw]) => [path, JSON.parse(raw) as T]);
}

/** Renames our libraries whose display name was also given to another library by the primary. */
function renameClashingLibraries(
  base: AdminFiles,
  ours: AdminFiles,
  theirs: AdminFiles,
  peerId: string,
): AdminFiles {
  const libraryPaths = new Set(
    [...base.keys(), ...ours.keys(), ...theirs.keys()].filter((path) =>
      path.startsWith("libraries/"),
    ),
  );
  const surviving = new Set(
    [...libraryPaths].filter((path) =>
      base.has(path)
        ? ours.has(path) && theirs.has(path)
        : ours.has(path) || theirs.has(path),
    ),
  );
  const created = (files: AdminFiles) =>
    entities<LibraryEntity>(files, "libraries")
      .filter(([path]) => surviving.has(path))
      .map(([, library]) => library);
  const theirLibraries = created(theirs);
  const ourLibraries = created(ours);
  const taken = new Set(
    [...theirLibraries, ...ourLibraries].map(({ name }) => name.toLowerCase()),
  );
  let result = ours;
  for (const library of ourLibraries) {
    const clash = theirLibraries.find(
      ({ id, name }) =>
        id !== library.id && name.toLowerCase() === library.name.toLowerCase(),
    );
    if (!clash) continue;
    const name = suffixedName(library.name, peerId, (candidate) =>
      taken.has(candidate.toLowerCase()),
    );
    taken.add(name.toLowerCase());
    const renamed = new Map(result);
    renamed.set(
      `libraries/${library.id}.json`,
      formatEntityJson({ id: library.id, name }),
    );
    result = renamed;
  }
  return result;
}

/** Each existing screen belongs to at most one Display Group; the primary's choice wins. */
function assignScreensOnce(
  merged: Map<string, string>,
  theirs: AdminFiles,
): void {
  const owner = new Map<string, string>();
  for (const files of [theirs, merged])
    for (const [path, group] of entities<DisplayGroupRecord>(
      files,
      "display-groups",
    ))
      for (const id of group.displayClientIds)
        if (
          !owner.has(id) &&
          merged.has(path) &&
          entityHasScreen(merged.get(path)!, id)
        )
          owner.set(id, path);
  for (const [path, group] of entities<DisplayGroupRecord>(
    merged,
    "display-groups",
  )) {
    const displayClientIds = group.displayClientIds.filter(
      (id) => owner.get(id) === path && merged.has(`clients/${id}.json`),
    );
    if (displayClientIds.length !== group.displayClientIds.length)
      merged.set(path, formatEntityJson({ ...group, displayClientIds }));
  }
}

function entityHasScreen(raw: string, id: string): boolean {
  return (JSON.parse(raw) as DisplayGroupRecord).displayClientIds.includes(id);
}

/** What `removeScope` does in the auth service, on the files. */
function removeLibraryRights(files: Map<string, string>, id: string): void {
  const scope = libraryScope(id);
  files.delete(`grants/${scopeFileId(scope)}.json`);
  for (const dir of ["passes", "invites", "pairings"])
    for (const [path, entity] of entities<LinkEntity>(files, dir)) {
      const grants = entity.grants.filter((grant) => grant.scope !== scope);
      if (grants.length === entity.grants.length) continue;
      if (grants.length || entity.groups?.length || dir === "pairings")
        files.set(path, formatEntityJson({ ...entity, grants }));
      else files.delete(path);
    }
}

/** Rights on a deleted library must not apply to a later library. */
function dropRemovedLibraryRights(
  merged: Map<string, string>,
  sides: AdminFiles[],
): void {
  for (const side of sides)
    for (const [path, { id }] of entities<LibraryEntity>(side, "libraries"))
      if (!merged.has(path)) removeLibraryRights(merged, id);
}

/** Merges the venue's (`ours`) and the primary's (`theirs`) admin repositories. */
export function mergeAdminRepositories(
  base: AdminFiles,
  ours: AdminFiles,
  theirs: AdminFiles,
  peerId: string,
): Map<string, string> {
  const mine = renameClashingLibraries(base, ours, theirs, peerId);
  const merged = mergeAdminFiles(base, mine, theirs, {
    peerId,
    admin: { scope: "server", role: "admin" },
  });
  dropRemovedLibraryRights(merged, [base, mine, theirs]);
  assignScreensOnce(merged, theirs);
  return merged;
}
