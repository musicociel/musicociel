import type { LiveParticipant } from "@musicociel/live";

export const SESSION_MANAGE = Symbol("session-manage");

export interface SessionManage {
  readonly room: string;
  readonly ready: boolean;
  readonly ended: boolean;
  readonly participants: LiveParticipant[];
  readonly canOpen: boolean;
  readonly message: string;
}
