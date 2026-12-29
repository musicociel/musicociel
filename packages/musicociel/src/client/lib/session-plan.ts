import { metadata } from "@musicociel/chordpro";
import {
  parseSetlist,
  resolveSetlistReference,
  type InlineLeadsheet,
} from "@musicociel/format";
import { parseSong } from "../../core/index.js";
import { isMusicocielPath, loadLibrarySong } from "./arrangement.js";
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
    const rawSource = await options.loadSource(
      target.library,
      target.path,
      targetHead,
    );
    let source = rawSource;
    let metadataPath = target.path;
    let metadataFormat: "chordpro" | "opensong" | undefined;
    let arrangementTitle: string | undefined;
    if (isMusicocielPath(target.path)) {
      // Arrangement entries keep referencing the `.musicociel` file so
      // arrangement identity (tracks, markers) survives into sessions;
      // only the metadata extraction uses the resolved song content.
      const loaded = await loadLibrarySong(target.library, target.path, {
        text: source,
        readFile: async (lib, file) => {
          let fileHead = heads.get(lib);
          if (!fileHead) {
            fileHead = isLocalLibraryId(lib)
              ? LOCAL_SONG_COMMIT
              : await options.getHead(lib);
            if (!fileHead) throw new Error(`Library not found: ${lib}`);
            heads.set(lib, fileHead);
          }
          return options.loadSource(lib, file, fileHead);
        },
      });
      source = loaded.text;
      metadataPath = loaded.contentPath;
      metadataFormat = loaded.format;
      arrangementTitle = loaded.title;
    }
    if (options.remote && isLocalLibraryId(target.library)) {
      const inline = await buildInlineSessionEntry(
        entry.id,
        { ...target, title: entry.title },
        async (lib, file) => {
          if (lib === target.library && file === target.path) return rawSource;
          let fileHead = heads.get(lib);
          if (!fileHead) {
            fileHead = isLocalLibraryId(lib)
              ? LOCAL_SONG_COMMIT
              : await options.getHead(lib);
            if (!fileHead) throw new Error(`Library not found: ${lib}`);
            heads.set(lib, fileHead);
          }
          return options.loadSource(lib, file, fileHead);
        },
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
          title: entry.title ?? arrangementTitle,
          key: entry.key,
          capo: entry.capo,
          comment: entry.comment,
        },
        metadataPath,
        metadataFormat,
      ),
    );
  }
  return plan;
}
