export interface LiveParticipant {
  id: string;
  name: string;
  online: boolean;
  connections: number;
  ready?: boolean;
}

export interface LivePlanEntry {
  id: string;
  library: string;
  path: string;
  commit: string;
  title?: string;
  artist?: string;
  key?: string;
  capo?: number;
  comment?: string;
}
