// Chromium stores smaller IndexedDB values directly in LevelDB; keep small
// values there and use file-backed blobs only for larger binary payloads.
export const INDEXEDDB_BLOB_THRESHOLD_BYTES = 64 * 1024;

export type StoredBinaryValue = ArrayBuffer | Blob;

function copyBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function blobFromBytes(bytes: Uint8Array): Blob {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return new Blob([bytes.buffer]);
  }
  return new Blob([copyBytes(bytes)]);
}

export function storeBinaryValue(bytes: Uint8Array): StoredBinaryValue {
  return bytes.byteLength >= INDEXEDDB_BLOB_THRESHOLD_BYTES
    ? blobFromBytes(bytes)
    : copyBytes(bytes);
}

export async function readStoredBinaryValue(
  value: StoredBinaryValue,
): Promise<Uint8Array<ArrayBuffer>> {
  if (value instanceof Blob) {
    return new Uint8Array(await value.arrayBuffer());
  }
  return new Uint8Array(value);
}
