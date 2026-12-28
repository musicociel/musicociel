const LONG_PRESS_MS = 350;
const MOVE_TOLERANCE = 8;
const MOUSE_THRESHOLD = 4;
const SCROLL_EDGE = 64;
const SCROLL_MAX_STEP = 14;

export function moveToIndex<T extends { id: string }>(
  items: T[],
  id: string,
  toIndex: number,
): T[] {
  const from = items.findIndex((item) => item.id === id);
  const to = Math.max(0, Math.min(items.length - 1, toIndex));
  if (from < 0 || from === to) return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Final index of row `from` when dropped at `y`, given every row's vertical midpoint. */
export function dropIndex(midpoints: number[], from: number, y: number) {
  return midpoints.filter((middle, index) => index !== from && middle < y)
    .length;
}

export function autoScrollStep(y: number, top: number, bottom: number) {
  const edge = Math.min(SCROLL_EDGE, (bottom - top) / 4);
  if (edge <= 0) return 0;
  const depth = y < top + edge ? y - (top + edge) : y - (bottom - edge);
  if (y >= top + edge && y <= bottom - edge) return 0;
  return Math.round(Math.max(-1, Math.min(1, depth / edge)) * SCROLL_MAX_STEP);
}

function scrollContainer(element: HTMLElement): HTMLElement | undefined {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node === document.body || node === document.documentElement) break;
    if (
      /auto|scroll/u.test(getComputedStyle(node).overflowY) &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
  }
  return undefined;
}

export interface RowDrag {
  /** Current row elements, in display order. */
  rows: () => HTMLElement[];
  /** Position of the dragged row in `rows()`, or -1 once it is gone. */
  from: () => number;
  onTarget: (to: number) => void;
  onDrop: (to: number) => void;
  onEnd: () => void;
}

/**
 * Tracks a drag started on a row handle: mouse drags start on movement, touch
 * and pen drags after a long press. Returns a function cancelling the drag.
 */
export function startRowDrag(event: PointerEvent, drag: RowDrag): () => void {
  const handle = event.currentTarget as HTMLElement;
  const { pointerId, pointerType, clientX: startX, clientY: startY } = event;
  const mouse = pointerType === "mouse";
  const listeners = new AbortController();
  let y = startY;
  let active = false;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function end() {
    listeners.abort();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    drag.onEnd();
  }

  function target() {
    const from = drag.from();
    if (from < 0) return undefined;
    const midpoints = drag.rows().map((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    return dropIndex(midpoints, from, y);
  }

  function tick() {
    const to = target();
    if (to === undefined) {
      end();
      return;
    }
    const container = scrollContainer(handle);
    const bounds = container?.getBoundingClientRect();
    const step = autoScrollStep(
      y,
      Math.max(0, bounds?.top ?? 0),
      Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight),
    );
    if (step) (container ?? window).scrollBy(0, step);
    drag.onTarget(to);
    frame = requestAnimationFrame(tick);
  }

  function activate() {
    active = true;
    tick();
  }

  function listen<K extends keyof WindowEventMap>(
    type: K,
    listener: (event: WindowEventMap[K]) => void,
  ) {
    window.addEventListener(type, listener, {
      capture: true,
      signal: listeners.signal,
    });
  }

  listen("pointermove", (move) => {
    if (move.pointerId !== pointerId) return;
    y = move.clientY;
    if (active) return;
    const distance = Math.hypot(move.clientX - startX, move.clientY - startY);
    if (mouse) {
      if (distance >= MOUSE_THRESHOLD) activate();
    } else if (distance > MOVE_TOLERANCE) {
      end();
    }
  });
  listen("pointerup", (up) => {
    if (up.pointerId !== pointerId) return;
    y = up.clientY;
    const to = active ? target() : undefined;
    end();
    if (to !== undefined) drag.onDrop(to);
  });
  listen("pointercancel", (cancel) => {
    if (cancel.pointerId === pointerId) end();
  });
  listen("keydown", (key) => {
    if (key.key !== "Escape") return;
    key.preventDefault();
    key.stopPropagation();
    end();
  });
  listen("blur", (blur) => {
    if (blur.target === window) end();
  });

  if (!mouse) timer = setTimeout(activate, LONG_PRESS_MS);
  return end;
}
