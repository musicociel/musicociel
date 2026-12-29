import { formatEntityJson, scopeFileId } from "./store.js";

export type AdminFiles = ReadonlyMap<string, string>;

export interface MergeAdminFilesOptions {
  /** Appended to a username created on both sides, for the `ours` account. */
  peerId: string;
  /** Scope and role whose last holder must survive the merge. */
  admin: { scope: string; role: string };
}

type JsonObject = Record<string, unknown>;

interface UserEntity extends JsonObject {
  id: string;
  localUsername?: string;
  identities?: { provider: string; subject: string }[];
  disabled?: boolean;
}

interface GrantsEntity extends JsonObject {
  scope: string;
  records: { id: string; subject: string; roles: string[] }[];
}

interface GroupEntity extends JsonObject {
  id: string;
  members: string[];
}

const STICKY_FLAGS = new Set(["disabled", "revoked", "used"]);
const SUBJECT_DIRS = { users: "user", devices: "device", groups: "group" };

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => same(a[key], b[key]));
}

function itemKey(item: unknown): string {
  if (isObject(item)) {
    if (typeof item.id === "string") return `id:${item.id}`;
    if (typeof item.provider === "string" && typeof item.subject === "string")
      return `identity:${JSON.stringify([item.provider, item.subject])}`;
    if (typeof item.scope === "string") return `scope:${item.scope}`;
  }
  return JSON.stringify(item);
}

function mergeSets(
  base: unknown[],
  ours: unknown[],
  theirs: unknown[],
): unknown[] {
  const index = (items: unknown[]) =>
    new Map(items.map((item) => [itemKey(item), item]));
  const [b, o, t] = [index(base), index(ours), index(theirs)];
  const merged: unknown[] = [];
  for (const key of new Set([...t.keys(), ...o.keys()])) {
    const inBoth = o.has(key) && t.has(key);
    if (!inBoth && b.has(key)) continue;
    merged.push(
      inBoth
        ? mergeValue("", b.get(key), o.get(key), t.get(key))
        : (t.get(key) ?? o.get(key)),
    );
  }
  return merged;
}

/** Three-way merge of one JSON value; `theirs` wins when both sides changed it. */
function mergeValue(
  key: string,
  base: unknown,
  ours: unknown,
  theirs: unknown,
): unknown {
  if (key === "uses" && typeof ours === "number" && typeof theirs === "number")
    return ours + theirs - (typeof base === "number" ? base : 0);
  if (
    key === "sessionVersion" &&
    typeof ours === "number" &&
    typeof theirs === "number" &&
    ours !== base &&
    theirs !== base
  )
    return Math.max(ours, theirs) + 1;
  if (same(ours, base)) return theirs;
  if (same(theirs, base)) return ours;
  if (isObject(ours) && isObject(theirs)) {
    const from = isObject(base) ? base : {};
    const merged: JsonObject = {};
    for (const name of new Set([
      ...Object.keys(theirs),
      ...Object.keys(ours),
    ])) {
      const value = mergeValue(name, from[name], ours[name], theirs[name]);
      if (value !== undefined) merged[name] = value;
    }
    return merged;
  }
  if (same(ours, theirs)) return theirs;
  if (STICKY_FLAGS.has(key)) return ours === true || theirs === true;
  if (key === "updated" && typeof ours === "string")
    return typeof theirs === "string" && theirs > ours ? theirs : ours;
  if (Array.isArray(ours) && Array.isArray(theirs))
    return mergeSets(Array.isArray(base) ? base : [], ours, theirs);
  return theirs;
}

function parse<T extends JsonObject>(raw: string | undefined): T | undefined {
  if (raw === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    return isObject(value) ? (value as T) : undefined;
  } catch {
    return undefined;
  }
}

type GrantsBySubject = Map<string, GrantsEntity["records"][number]>;

/** Editing a grant gives it a new id, so only its subject identifies it. */
function grantsBySubject(records: GrantsEntity["records"]): GrantsBySubject {
  const bySubject: GrantsBySubject = new Map();
  for (const record of records) {
    const known = bySubject.get(record.subject);
    bySubject.set(
      record.subject,
      known
        ? { ...known, roles: [...new Set([...known.roles, ...record.roles])] }
        : record,
    );
  }
  return bySubject;
}

function mergeGrants(
  base: GrantsEntity | undefined,
  ours: GrantsEntity | undefined,
  theirs: GrantsEntity | undefined,
): GrantsEntity | undefined {
  const scope = (theirs ?? ours ?? base)?.scope;
  if (scope === undefined) return undefined;
  const [b, o, t] = [base, ours, theirs].map((file) =>
    grantsBySubject(file?.records ?? []),
  ) as [GrantsBySubject, GrantsBySubject, GrantsBySubject];
  const bySubject: GrantsBySubject = new Map();
  for (const subject of new Set([...t.keys(), ...o.keys()])) {
    const [was, mine, their] = [b, o, t].map((side) => side.get(subject));
    if (was && (!mine || !their)) continue;
    const roles = mergeSets(
      was?.roles ?? [],
      mine?.roles ?? [],
      their?.roles ?? [],
    ) as string[];
    if (roles.length) bySubject.set(subject, { ...(their ?? mine)!, roles });
  }
  return bySubject.size
    ? {
        scope,
        records: [...bySubject.values()].sort((a, b) =>
          a.id.localeCompare(b.id),
        ),
      }
    : undefined;
}

/** Merges one entity file. A deletion on either side wins over an edit. */
export function mergeAdminFile(
  path: string,
  base: string | undefined,
  ours: string | undefined,
  theirs: string | undefined,
): string | undefined {
  if (ours === base) return theirs;
  if (theirs === base) return ours;
  // With a base, equal results still are two changes: both may count one use.
  if (base === undefined && ours === theirs) return theirs;
  if (path.startsWith("grants/")) {
    const merged = mergeGrants(
      parse<GrantsEntity>(base),
      parse<GrantsEntity>(ours),
      parse<GrantsEntity>(theirs),
    );
    return merged && formatEntityJson(merged);
  }
  if (ours === undefined || theirs === undefined) return undefined;
  const [o, t] = [parse(ours), parse(theirs)];
  if (!o || !t) return t || !o ? theirs : ours;
  return formatEntityJson(mergeValue("", parse(base), o, t));
}

function entities<T extends JsonObject>(files: AdminFiles, dir: string): T[] {
  return [...files]
    .filter(([path]) => path.startsWith(`${dir}/`))
    .map(([, raw]) => parse<T>(raw))
    .filter((entity) => entity !== undefined);
}

function identityKeys(user: UserEntity): string[] {
  return (user.identities ?? []).map(itemKey);
}

/** `name-suffix`, numbered until it is free, in 63 characters. */
export function suffixedName(
  name: string,
  suffix: string,
  isTaken: (candidate: string) => boolean,
): string {
  const tail = suffix
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .slice(0, 20);
  const stem = `${name.slice(0, 38)}-${tail || "local"}`;
  let candidate = stem;
  for (let n = 2; isTaken(candidate); n += 1)
    candidate = `${stem}-${String(n)}`;
  return candidate;
}

/** Renames or joins accounts that both sides created for the same sign-in. */
function reconcileNewAccounts(
  base: AdminFiles,
  ours: AdminFiles,
  theirs: AdminFiles,
  peerId: string,
): Map<string, string> {
  const result = new Map(ours);
  const theirUsers = entities<UserEntity>(theirs, "users");
  const ourUsers = entities<UserEntity>(ours, "users");
  const taken = new Set(
    [...theirUsers, ...ourUsers].flatMap((u) => u.localUsername ?? []),
  );
  const joined = new Map<string, string>();
  const disabledTwins: UserEntity[] = [];
  for (const user of ourUsers) {
    const others = theirUsers.filter((other) => other.id !== user.id);
    const path = `users/${user.id}.json`;
    const next: UserEntity = { ...user };
    const twin = others.find((other) =>
      identityKeys(other).some((key) => identityKeys(user).includes(key)),
    );
    if (twin) {
      if (user.disabled) disabledTwins.push(twin);
      if (!base.has(path) && !user.localUsername) {
        joined.set(`user:${user.id}`, `user:${twin.id}`);
        result.delete(path);
        continue;
      }
      const theirKeys = identityKeys(twin);
      next.identities = (user.identities ?? []).filter(
        (identity) => !theirKeys.includes(itemKey(identity)),
      );
    }
    if (
      user.localUsername &&
      others.some((other) => other.localUsername === user.localUsername)
    ) {
      const candidate = suffixedName(user.localUsername, peerId, (name) =>
        taken.has(name),
      );
      taken.add(candidate);
      next.localUsername = candidate;
    }
    if (!same(next, user)) result.set(path, formatEntityJson(next));
  }
  for (const twin of disabledTwins) {
    const path = `users/${twin.id}.json`;
    const known = parse<UserEntity>(result.get(path));
    if (known || !base.has(path))
      result.set(
        path,
        formatEntityJson({ ...(known ?? twin), disabled: true }),
      );
  }
  if (!joined.size) return result;
  const rename = (subject: string) => joined.get(subject) ?? subject;
  for (const [path, raw] of result) {
    if (path.startsWith("grants/")) {
      const file = parse<GrantsEntity>(raw);
      if (file)
        result.set(
          path,
          formatEntityJson({
            ...file,
            records: file.records.map((record) => ({
              ...record,
              subject: rename(record.subject),
            })),
          }),
        );
    } else if (path.startsWith("groups/")) {
      const group = parse<GroupEntity>(raw);
      if (group)
        result.set(
          path,
          formatEntityJson({
            ...group,
            members: [...new Set(group.members.map(rename))],
          }),
        );
    } else if (path.startsWith("pats/")) {
      const pat = parse<JsonObject & { userId: string }>(raw);
      const target = pat && joined.get(`user:${pat.userId}`);
      if (target)
        result.set(
          path,
          formatEntityJson({ ...pat, userId: target.slice("user:".length) }),
        );
    }
  }
  return result;
}

function dropRemovedSubjects(
  merged: Map<string, string>,
  sides: AdminFiles[],
): void {
  const removed = new Set<string>();
  for (const [dir, kind] of Object.entries(SUBJECT_DIRS))
    for (const side of sides)
      for (const path of side.keys())
        if (path.startsWith(`${dir}/`) && !merged.has(path))
          removed.add(`${kind}:${path.slice(dir.length + 1, -".json".length)}`);
  if (!removed.size) return;
  for (const [path, raw] of [...merged]) {
    if (path.startsWith("grants/")) {
      const file = parse<GrantsEntity>(raw);
      const records = file?.records.filter((r) => !removed.has(r.subject));
      if (!file || records?.length === file.records.length) continue;
      if (records?.length)
        merged.set(path, formatEntityJson({ ...file, records }));
      else merged.delete(path);
    } else if (path.startsWith("groups/")) {
      const group = parse<GroupEntity>(raw);
      const members = group?.members.filter((member) => !removed.has(member));
      if (group && members?.length !== group.members.length)
        merged.set(path, formatEntityJson({ ...group, members }));
    } else if (path.startsWith("pats/")) {
      const pat = parse<JsonObject & { userId: string }>(raw);
      if (pat && removed.has(`user:${pat.userId}`)) merged.delete(path);
    }
  }
}

/** An address stays verified only if a side verified that same address. */
function keepVerifiedEmails(
  merged: Map<string, string>,
  sides: AdminFiles[],
): void {
  for (const user of entities<UserEntity>(merged, "users")) {
    const path = `users/${user.id}.json`;
    const verified = sides.some((side) => {
      const known = parse<UserEntity>(side.get(path));
      return known?.emailVerified && known.email === user.email;
    });
    if (user.emailVerified && !verified)
      merged.set(path, formatEntityJson({ ...user, emailVerified: false }));
  }
}

/** Tokens can carry the groups of a sign-in: they end when it is unlinked. */
function dropUnlinkedSignInTokens(
  merged: Map<string, string>,
  base: AdminFiles,
): void {
  const unlinked = new Set<string>();
  for (const user of entities<UserEntity>(base, "users")) {
    const now = parse<UserEntity>(merged.get(`users/${user.id}.json`));
    const kept = now ? identityKeys(now) : [];
    if (identityKeys(user).some((key) => !kept.includes(key)))
      unlinked.add(user.id);
  }
  for (const [path, raw] of [...merged]) {
    if (!path.startsWith("pats/")) continue;
    const pat = parse<JsonObject & { userId: string }>(raw);
    if (pat?.sessionGroups !== undefined && unlinked.has(pat.userId))
      merged.delete(path);
  }
}

function keepAnAdmin(
  merged: Map<string, string>,
  theirs: AdminFiles,
  admin: MergeAdminFilesOptions["admin"],
): void {
  const grantsPath = `grants/${scopeFileId(admin.scope)}.json`;
  const adminSubjects = (files: AdminFiles): string[] =>
    (parse<GrantsEntity>(files.get(grantsPath))?.records ?? []).flatMap((r) =>
      r.roles.includes(admin.role) ? r.subject : [],
    );
  const admins = (files: AdminFiles): UserEntity[] => {
    const subjects = adminSubjects(files);
    const members = entities<GroupEntity>(files, "groups")
      .filter((group) => subjects.includes(`group:${group.id}`))
      .flatMap((group) => group.members);
    const allowed = new Set([...subjects, ...members]);
    return entities<UserEntity>(files, "users").filter(
      (user) => !user.disabled && allowed.has(`user:${user.id}`),
    );
  };
  // A group without a file comes from an OIDC provider, which names its members.
  const hasOidcAdmins = adminSubjects(merged).some(
    (subject) =>
      subject.startsWith("group:") &&
      !merged.has(`groups/${subject.slice("group:".length)}.json`),
  );
  if (hasOidcAdmins || admins(merged).length) return;
  const kept = admins(theirs);
  if (!kept.length) return;
  // Restore only what makes them admins: other changes, like a new password or
  // a removed right, stay.
  const file = parse<GrantsEntity>(merged.get(grantsPath)) ?? {
    scope: admin.scope,
    records: [],
  };
  const records = [...file.records];
  const theirRecords = parse<GrantsEntity>(theirs.get(grantsPath))!.records;
  for (const user of kept) {
    const path = `users/${user.id}.json`;
    merged.set(
      path,
      formatEntityJson({
        ...(parse<UserEntity>(merged.get(path)) ?? user),
        disabled: undefined,
      }),
    );
    const subject = `user:${user.id}`;
    const index = records.findIndex((record) => record.subject === subject);
    const record = records[index];
    if (!record)
      records.push({
        id: theirRecords.find((r) => r.subject === subject)?.id ?? user.id,
        subject,
        roles: [admin.role],
      });
    else if (!record.roles.includes(admin.role))
      records[index] = { ...record, roles: [...record.roles, admin.role] };
  }
  merged.set(grantsPath, formatEntityJson({ ...file, records }));
}

/**
 * Three-way merge of two admin repositories, record by record. `theirs` is the
 * primary server: it wins when both sides changed the same field.
 */
export function mergeAdminFiles(
  base: AdminFiles,
  ours: AdminFiles,
  theirs: AdminFiles,
  options: MergeAdminFilesOptions,
): Map<string, string> {
  const mine = reconcileNewAccounts(base, ours, theirs, options.peerId);
  const merged = new Map<string, string>();
  for (const path of new Set([
    ...base.keys(),
    ...mine.keys(),
    ...theirs.keys(),
  ])) {
    const content = mergeAdminFile(
      path,
      base.get(path),
      mine.get(path),
      theirs.get(path),
    );
    if (content !== undefined) merged.set(path, content);
  }
  keepVerifiedEmails(merged, [mine, theirs]);
  dropRemovedSubjects(merged, [base, mine, theirs]);
  dropUnlinkedSignInTokens(merged, base);
  keepAnAdmin(merged, theirs, options.admin);
  return merged;
}
