interface PendingElevation {
  settle: (confirmed: boolean) => void;
}

interface StoredElevationRequest {
  url: string;
  method: string;
  body?: string;
}

const PENDING_ELEVATION_KEY = "musicociel:pending-elevation";

let pending: PendingElevation | undefined;
const listeners = new Set<(active: boolean) => void>();

function notify(): void {
  const active = pending !== undefined;
  for (const listener of listeners) listener(active);
}

export function watchElevationPending(
  listener: (active: boolean) => void,
): () => void {
  listeners.add(listener);
  listener(pending !== undefined);
  return () => {
    listeners.delete(listener);
  };
}

async function isElevationRequired(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  try {
    const body = (await response.clone().json()) as { error?: string };
    return body.error === "elevation_required";
  } catch {
    return false;
  }
}

function requestElevation(input: string, init?: RequestInit): Promise<boolean> {
  pending?.settle(false);
  const stored: StoredElevationRequest = {
    url: input,
    method: init?.method ?? "GET",
    ...(typeof init?.body === "string" ? { body: init.body } : {}),
  };
  try {
    sessionStorage.setItem(PENDING_ELEVATION_KEY, JSON.stringify(stored));
  } catch {
    // Storage may be unavailable in restricted browser contexts.
  }
  return new Promise((resolve) => {
    pending = {
      settle(confirmed) {
        pending = undefined;
        notify();
        resolve(confirmed);
      },
    };
    notify();
  });
}

export async function elevatedFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(input, init);
  if (!(await isElevationRequired(response))) return response;
  if (!(await requestElevation(input, init))) return response;
  return fetch(input, init);
}

export function completeElevation(confirmed: boolean): void {
  try {
    sessionStorage.removeItem(PENDING_ELEVATION_KEY);
  } catch {
    // Storage may be unavailable in restricted browser contexts.
  }
  pending?.settle(confirmed);
}

export async function replayElevatedRequest(): Promise<boolean> {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(PENDING_ELEVATION_KEY);
    if (raw) sessionStorage.removeItem(PENDING_ELEVATION_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  try {
    const stored = JSON.parse(raw) as StoredElevationRequest;
    const response = await fetch(stored.url, {
      method: stored.method,
      ...(stored.body !== undefined
        ? {
            headers: { "Content-Type": "application/json" },
            body: stored.body,
          }
        : {}),
    });
    return response.ok;
  } catch {
    return false;
  }
}
