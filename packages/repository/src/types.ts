export type RepositoryAccess = "read" | "write" | "admin";

export type RepositoryKind =
  | "indexeddb"
  | "opfs"
  | "fs-folder"
  | "snapshot-folder"
  | "local-files"
  | "remote";

export interface RepositoryCapabilities {
  readonly write: boolean;
  readonly delete: boolean;
  readonly history: boolean;
  readonly sync: boolean;
  readonly watch: boolean;
  readonly downloadOnSave?: boolean;
}

export interface RepositoryEntry {
  readonly path: string;
  readonly size?: number;
  readonly lastModified?: number;
}

export type RepositoryFileChange =
  | { readonly path: string; readonly content: Uint8Array | string }
  | { readonly path: string; readonly delete: true };

export interface RepositoryWriteOptions {
  readonly message?: string;
  readonly expectedHead?: string;
}

export interface RepositoryWriteResult {
  readonly head?: string;
  readonly downloaded?: boolean;
}

export class RepositoryConflictError extends Error {
  readonly status = 409;
  constructor(message = "Repository conflict") {
    super(message);
    this.name = "RepositoryConflictError";
  }
}

export class RepositoryAccessError extends Error {
  constructor(
    readonly status: 401 | 403,
    message = `Access denied (${status})`,
  ) {
    super(message);
    this.name = "RepositoryAccessError";
  }
}

export interface RepositoryBackend {
  readonly id: string;
  readonly name: string;
  readonly kind: RepositoryKind;
  readonly access: RepositoryAccess;
  readonly capabilities: RepositoryCapabilities;
  list(): Promise<RepositoryEntry[]>;
  read(path: string): Promise<Uint8Array>;
  readText(path: string): Promise<string>;
  readAt?(version: string, path: string): Promise<Uint8Array>;
  write(
    changes: readonly RepositoryFileChange[],
    options?: string | RepositoryWriteOptions,
  ): Promise<RepositoryWriteResult | void>;
  delete(
    path: string,
    options?: string | RepositoryWriteOptions,
  ): Promise<RepositoryWriteResult | void>;
  exists(path: string): Promise<boolean>;
  head?(): Promise<string | undefined>;
  sync?(): Promise<void>;
  refresh?(): Promise<void>;
  clear?(): Promise<void> | void;
}

export function toBytes(content: Uint8Array | string): Uint8Array {
  return typeof content === "string"
    ? new TextEncoder().encode(content)
    : content;
}

export function toText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
