export interface DeviceInfo {
  id: string;
  code: string;
  name: string;
  label?: string;
  created: string;
  lastSeen: string;
}

export interface UserInfo {
  id: string;
  name: string;
  groups: string[];
}

export interface GroupInfo {
  id: string;
  name: string;
  members: string[];
  created: string;
}

export type LinkTarget = "any" | "user" | "device";

export const MAX_LINK_GRANTS = 16;
export const MAX_LINK_GROUPS = 16;

export interface Principal {
  device?: DeviceInfo;
  /** Internal token digest captured at authentication time to invalidate rotated tokens. */
  readonly deviceTokenHash?: string;
  user?: UserInfo;
}

export function deviceSubject(deviceId: string): string {
  return `device:${deviceId}`;
}

export function userSubject(userId: string): string {
  return `user:${userId}`;
}

export function groupSubject(groupId: string): string {
  return `group:${groupId}`;
}

export function isDeviceSubject(subject: string): boolean {
  return subject.startsWith("device:") && subject.length > "device:".length;
}

export function isUserSubject(subject: string): boolean {
  return subject.startsWith("user:") && subject.length > "user:".length;
}

export function isGroupSubject(subject: string): boolean {
  return subject.startsWith("group:") && subject.length > "group:".length;
}

export interface TokenStore {
  get(): Promise<string | undefined>;
  set(token: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  private token: string | undefined;
  async get() {
    return this.token;
  }
  async set(token: string) {
    this.token = token;
  }
  async clear() {
    this.token = undefined;
  }
}
