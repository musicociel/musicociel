import type { LiveParticipant } from "@musicociel/live";

export const SESSION_MANAGE = Symbol("session-manage");

export interface SessionManage {
  readonly room: string;
  readonly ready: boolean;
  readonly ended: boolean;
  readonly rights: string[];
  readonly scope: string;
  readonly participants: LiveParticipant[];
  readonly currentDeviceId: string;
  readonly canShare: boolean;
  readonly canListParticipants: boolean;
  readonly canManageRights: boolean;
  readonly message: string;
  readonly serverUrls: string[];
  readonly selectedServerUrl: string;
  readonly peopleRevision: number;
  readonly linksRevision: number;
  selectServerUrl(url: string): void;
}
