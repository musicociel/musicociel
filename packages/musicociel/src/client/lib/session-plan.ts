import { metadata } from "@musicociel/chordpro";
import {
  parseSetlist,
  resolveSetlistReference,
  type InlineLeadsheet,
} from "@musicociel/format";
import { parseSong } from "../../core/index.js";
import type { SessionPlanEntry } from "../../protocol/index.js";
import { buildInlineSessionEntry } from "./current-list.js";
import { isLocalLibraryId } from "./local-repositories.js";
import { LOCAL_SONG_COMMIT } from "./local-sessions.js";
import { sessionPlanEntryFromSource } from "./session-state.js";

function inlineMetadata(
  leadsheet: InlineLeadsheet,
): ReturnType<typeof metadata> {
  try {
    return metadata(parseSong("", leadsheet.content, leadsheet.type));
  } catch {
    return {};
  }
}

export async function planFromSetlist(
  library: string,
  setlistPath: string,
  head: string,
  options: {
    /** True for sessions shared with other devices, which cannot read local libraries. */
    remote: boolean;
    loadSource: (
      library: string,
      path: string,
      commit: string,
    ) => Promise<string>;
    getHead: (library: string) => Promise<string | undefined>;
  },
): Promise<SessionPlanEntry[]> {
  const setlist = parseSetlist(
    await options.loadSource(library, setlistPath, head),
  );
  const heads = new Map<string, string>([[library, head]]);
  const plan: SessionPlanEntry[] = [];
  for (const entry of setlist.entries) {
    const overrides = {
      ...(entry.key ? { key: entry.key } : {}),
      ...(entry.capo !== undefined ? { capo: entry.capo } : {}),
      ...(entry.comment ? { comment: entry.comment } : {}),
    };
    if (entry.leadsheet) {
      const songMetadata = inlineMetadata(entry.leadsheet);
      const title = entry.title?.trim() || songMetadata.title;
      plan.push({
        id: entry.id,
        leadsheet: entry.leadsheet,
        ...(title ? { title } : {}),
        ...(songMetadata.artist ? { artist: songMetadata.artist } : {}),
        ...overrides,
      });
      continue;
    }
    if (!entry.extends) continue;
    const target = resolveSetlistReference(library, setlistPath, entry.extends);
    let targetHead = heads.get(target.library);
    if (!targetHead) {
      targetHead = isLocalLibraryId(target.library)
        ? LOCAL_SONG_COMMIT
        : await options.getHead(target.library);
      if (!targetHead) throw new Error(`Library not found: ${target.library}`);
      heads.set(target.library, targetHead);
    }
    const source = await options.loadSource(
      target.library,
      target.path,
      targetHead,
    );
    if (options.remote && isLocalLibraryId(target.library)) {
      const inline = await buildInlineSessionEntry(
        entry.id,
        { ...target, title: entry.title },
        async () => source,
      );
      plan.push({ ...inline, ...overrides });
      continue;
    }
    plan.push(
      sessionPlanEntryFromSource(
        {
          id: entry.id,
          library: target.library,
          path: target.path,
          commit: targetHead,
        },
        source,
        {
          title: entry.title,
          key: entry.key,
          capo: entry.capo,
          comment: entry.comment,
        },
      ),
    );
  }
  return plan;
}
