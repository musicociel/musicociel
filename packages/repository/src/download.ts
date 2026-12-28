import { toBytes } from "./types.js";

export interface SaveFileOptions {
  readonly mimeType?: string;
  readonly description?: string;
  readonly accept?: Record<string, string[]>;
}

interface SavePickerWindow {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<{
    createWritable(): Promise<{
      write(data: Uint8Array | Blob | string): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
}

export function supportsSaveFilePicker(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof (window as unknown as SavePickerWindow).showSaveFilePicker ===
      "function"
  );
}

export function triggerBrowserDownload(
  filename: string,
  data: Uint8Array | string,
  mimeType = "text/plain;charset=utf-8",
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    throw new Error("Browser download is unavailable in this environment");
  }
  const bytes = toBytes(data);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function saveFileToDisk(
  filename: string,
  data: Uint8Array | string,
  options: SaveFileOptions = {},
): Promise<"saved" | "downloaded" | "cancelled"> {
  const mimeType = options.mimeType ?? "text/plain;charset=utf-8";
  if (supportsSaveFilePicker()) {
    const picker = (window as unknown as SavePickerWindow).showSaveFilePicker!;
    try {
      const handle = await picker({
        suggestedName: filename,
        ...(options.accept
          ? {
              types: [
                {
                  ...(options.description
                    ? { description: options.description }
                    : {}),
                  accept: options.accept,
                },
              ],
            }
          : {}),
      });
      const writable = await handle.createWritable();
      try {
        await writable.write(toBytes(data));
      } finally {
        await writable.close();
      }
      return "saved";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return "cancelled";
      }
      // Fall back to download if picker fails (e.g. unsupported MIME/policy).
    }
  }
  triggerBrowserDownload(filename, data, mimeType);
  return "downloaded";
}
