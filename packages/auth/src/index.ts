export interface DeviceInfo {
  id: string;
  name: string;
  created: string;
  lastSeen: string;
}

export const MAX_LINK_GRANTS = 16;

export type Principal =
  | { kind: "localhost"; device?: DeviceInfo }
  | { kind: "device"; device: DeviceInfo }
  | { kind: "anonymous" };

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
