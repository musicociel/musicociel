import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  createDirFileStore,
  diffEntityChanges,
  formatEntityJson,
  readJsonEntities,
} from "@musicociel/auth/server";
import type { AdminFileStoreLike } from "./admin-store.js";

export interface DisplayGroupRecord {
  id: string;
  name: string;
  displayClientIds: string[];
  created: string;
}

export interface DisplayGroupStore {
  list(): DisplayGroupRecord[];
  get(id: string): DisplayGroupRecord | undefined;
  groupOfDisplay(clientId: string): DisplayGroupRecord | undefined;
  create(
    name: string,
    displayClientIds?: string[],
  ): Promise<DisplayGroupRecord>;
  update(
    id: string,
    patch: { name?: string; displayClientIds?: string[] },
  ): Promise<DisplayGroupRecord | undefined>;
  assignDisplay(groupId: string, clientId: string): Promise<void>;
  removeDisplay(clientId: string): Promise<void>;
  remove(id: string): Promise<boolean>;
  reload(): Promise<void>;
  // Runtime casting state (displayGroupId -> session room)
  getCastRoom(groupId: string): string | undefined;
  getCastRoomForDisplay(clientId: string): string | undefined;
  getGroupsForRoom(room: string): string[];
  setCastRoom(
    groupId: string,
    room: string | undefined,
  ): {
    previousRoom: string | undefined;
    displayClientIds: string[];
  };
  clearRoom(room: string): string[];
}

function randomId(): string {
  return randomBytes(8).toString("base64url");
}

function sanitizeName(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/\s+/gu, " ").slice(0, 80);
  return cleaned || fallback;
}

export async function createDisplayGroupStore(
  dataDir: string,
  options: { store?: AdminFileStoreLike } = {},
): Promise<DisplayGroupStore> {
  const store = options.store ?? createDirFileStore(join(dataDir, "auth"));
  let groups: DisplayGroupRecord[] = [];
  let savedGroups = new Map<string, string>();
  const castByGroup = new Map<string, string>();

  async function loadFromStore(): Promise<void> {
    groups = await readJsonEntities<DisplayGroupRecord>(
      store,
      "display-groups",
    );
    savedGroups = new Map(
      groups.map((g) => [`display-groups/${g.id}.json`, formatEntityJson(g)]),
    );
  }

  await loadFromStore();

  let writeQueue: Promise<void> = Promise.resolve();
  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const result = writeQueue.then(fn, fn);
    writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function save(message: string): Promise<void> {
    const diff = diffEntityChanges(
      "display-groups",
      savedGroups,
      groups,
      (g) => g.id,
    );
    if (diff.changes.length === 0) return;
    await store.commit(diff.changes, message);
    savedGroups = diff.nextMap;
  }

  return {
    list() {
      return groups.map((g) => ({
        ...g,
        displayClientIds: [...g.displayClientIds],
      }));
    },
    get(id) {
      const found = groups.find((g) => g.id === id);
      return found
        ? { ...found, displayClientIds: [...found.displayClientIds] }
        : undefined;
    },
    groupOfDisplay(clientId) {
      const found = groups.find((g) => g.displayClientIds.includes(clientId));
      return found
        ? { ...found, displayClientIds: [...found.displayClientIds] }
        : undefined;
    },
    async create(name, displayClientIds = []) {
      return serialize(async () => {
        const cleanedIds = [...new Set(displayClientIds)];
        // Each display belongs to at most one Display Group.
        groups = groups.map((g) => ({
          ...g,
          displayClientIds: g.displayClientIds.filter(
            (id) => !cleanedIds.includes(id),
          ),
        }));
        const record: DisplayGroupRecord = {
          id: randomId(),
          name: sanitizeName(name, "Display Group"),
          displayClientIds: cleanedIds,
          created: new Date().toISOString(),
        };
        groups = [...groups, record];
        await save(`Create display group ${record.name}`);
        return { ...record, displayClientIds: [...record.displayClientIds] };
      });
    },
    async update(id, patch) {
      return serialize(async () => {
        const existing = groups.find((g) => g.id === id);
        if (!existing) return undefined;
        const nextIds =
          patch.displayClientIds !== undefined
            ? [...new Set(patch.displayClientIds)]
            : existing.displayClientIds;
        const updated: DisplayGroupRecord = {
          ...existing,
          name:
            patch.name !== undefined
              ? sanitizeName(patch.name, existing.name)
              : existing.name,
          displayClientIds: nextIds,
        };
        groups = groups.map((g) => {
          if (g.id === id) return updated;
          return {
            ...g,
            displayClientIds: g.displayClientIds.filter(
              (cid) => !nextIds.includes(cid),
            ),
          };
        });
        await save(`Update display group ${updated.name}`);
        return { ...updated, displayClientIds: [...updated.displayClientIds] };
      });
    },
    async assignDisplay(groupId, clientId) {
      await serialize(async () => {
        const target = groups.find((g) => g.id === groupId);
        if (!target) return;
        groups = groups.map((g) => {
          const filtered = g.displayClientIds.filter((id) => id !== clientId);
          if (g.id === groupId) {
            return { ...g, displayClientIds: [...filtered, clientId] };
          }
          return { ...g, displayClientIds: filtered };
        });
        await save(`Assign display ${clientId} to group ${groupId}`);
      });
    },
    async removeDisplay(clientId) {
      await serialize(async () => {
        let changed = false;
        groups = groups.map((g) => {
          if (!g.displayClientIds.includes(clientId)) return g;
          changed = true;
          return {
            ...g,
            displayClientIds: g.displayClientIds.filter(
              (id) => id !== clientId,
            ),
          };
        });
        if (changed) await save(`Remove display ${clientId}`);
      });
    },
    async remove(id) {
      return serialize(async () => {
        const before = groups.length;
        groups = groups.filter((g) => g.id !== id);
        castByGroup.delete(id);
        if (groups.length === before) return false;
        await save(`Delete display group ${id}`);
        return true;
      });
    },
    async reload() {
      await serialize(async () => {
        await loadFromStore();
      });
    },
    getCastRoom(groupId) {
      return castByGroup.get(groupId);
    },
    getCastRoomForDisplay(clientId) {
      const group = groups.find((g) => g.displayClientIds.includes(clientId));
      return group ? castByGroup.get(group.id) : undefined;
    },
    getGroupsForRoom(room) {
      const out: string[] = [];
      for (const [groupId, castRoom] of castByGroup.entries()) {
        if (castRoom === room) out.push(groupId);
      }
      return out;
    },
    setCastRoom(groupId, room) {
      const previousRoom = castByGroup.get(groupId);
      if (room) castByGroup.set(groupId, room);
      else castByGroup.delete(groupId);
      const group = groups.find((g) => g.id === groupId);
      return {
        previousRoom,
        displayClientIds: group ? [...group.displayClientIds] : [],
      };
    },
    clearRoom(room) {
      const affectedDisplays: string[] = [];
      for (const [groupId, castRoom] of [...castByGroup.entries()]) {
        if (castRoom !== room) continue;
        castByGroup.delete(groupId);
        const group = groups.find((g) => g.id === groupId);
        if (group) affectedDisplays.push(...group.displayClientIds);
      }
      return affectedDisplays;
    },
  };
}
