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
  name: string;
  createdAt: string;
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

function replaceString(value: unknown, from: string, to: string): unknown {
  if (value === from) return to;
  if (Array.isArray(value))
    return value.map((item) => replaceString(item, from, to));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      replaceString(item, from, to),
    ]),
  );
}

/** Renames our libraries whose name was also given to another library by the primary. */
function renameClashingLibraries(
  base: AdminFiles,
  ours: AdminFiles,
  theirs: AdminFiles,
  peerId: string,
): AdminFiles {
  const created = (files: AdminFiles) =>
    entities<LibraryEntity>(files, "libraries").map(([, library]) => library);
  const known = new Set(created(base).map((library) => library.createdAt));
  const theirLibraries = created(theirs);
  const ourLibraries = created(ours);
  const taken = new Set(
    [...theirLibraries, ...ourLibraries].map(({ name }) => name.toLowerCase()),
  );
  let result = ours;
  for (const library of ourLibraries) {
    const clash = theirLibraries.find(
      ({ name }) => name.toLowerCase() === library.name.toLowerCase(),
    );
    if (
      !clash ||
      clash.createdAt === library.createdAt ||
      known.has(library.createdAt) ||
      known.has(clash.createdAt)
    )
      continue;
    const name = suffixedName(library.name, peerId, (candidate) =>
      taken.has(candidate.toLowerCase()),
    );
    taken.add(name.toLowerCase());
    const [from, to] = [libraryScope(library.name), libraryScope(name)];
    const renamed = new Map<string, string>();
    for (const [path, raw] of result) {
      if (path === `libraries/${library.name}.json`)
        renamed.set(
          `libraries/${name}.json`,
          formatEntityJson({ ...library, name }),
        );
      else if (raw.includes(from))
        renamed.set(
          path === `grants/${scopeFileId(from)}.json`
            ? `grants/${scopeFileId(to)}.json`
            : path,
          formatEntityJson(replaceString(JSON.parse(raw), from, to)),
        );
      else renamed.set(path, raw);
    }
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
function removeLibraryRights(files: Map<string, string>, name: string): void {
  const scope = libraryScope(name);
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

/** Forgets a library, and the rights on it, where it was since replaced by another of that name. */
function dropReplacedLibraries(
  base: AdminFiles,
  ours: AdminFiles,
  theirs: AdminFiles,
): [AdminFiles, AdminFiles, AdminFiles] {
  const sides = [base, ours, theirs].map((side) => new Map(side)) as [
    Map<string, string>,
    Map<string, string>,
    Map<string, string>,
  ];
  const [was, mine, their] = sides.map(
    (side) => new Map(entities<LibraryEntity>(side, "libraries")),
  ) as [LibrariesByPath, LibrariesByPath, LibrariesByPath];
  for (const path of new Set([...mine.keys(), ...their.keys()])) {
    const [b, o, t] = [was, mine, their].map((side) => side.get(path));
    const current = t && t.createdAt !== b?.createdAt ? t : (o ?? t)!;
    [b, o, t].forEach((library, index) => {
      if (!library || library.createdAt === current.createdAt) return;
      sides[index]!.delete(path);
      removeLibraryRights(sides[index]!, library.name);
    });
  }
  return sides;
}

type LibrariesByPath = Map<string, LibraryEntity>;

/** Rights on a library deleted on either side must not apply to a later library of that name. */
function dropRemovedLibraryRights(
  merged: Map<string, string>,
  sides: AdminFiles[],
): void {
  for (const side of sides)
    for (const [path, { name }] of entities<LibraryEntity>(side, "libraries"))
      if (!merged.has(path)) removeLibraryRights(merged, name);
}

/** Merges the venue's (`ours`) and the primary's (`theirs`) admin repositories. */
export function mergeAdminRepositories(
  base: AdminFiles,
  ours: AdminFiles,
  theirs: AdminFiles,
  peerId: string,
): Map<string, string> {
  const [was, mine, their] = dropReplacedLibraries(
    base,
    renameClashingLibraries(base, ours, theirs, peerId),
    theirs,
  );
  const merged = mergeAdminFiles(was, mine, their, {
    peerId,
    admin: { scope: "server", role: "admin" },
  });
  dropRemovedLibraryRights(merged, [was, mine, their]);
  assignScreensOnce(merged, their);
  return merged;
}
