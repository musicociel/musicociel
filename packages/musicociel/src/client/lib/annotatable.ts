import type { ChordProLine } from "@musicociel/chordpro";

export interface AnnotatableParams {
  line: ChordProLine | undefined;
  annotating: boolean;
  onAnnotate: ((line: ChordProLine) => void) | undefined;
}

const LONG_PRESS_MS = 500;

/** Lets a line receive a note: tap while adding, long press or context menu. */
export function annotatable(params: AnnotatableParams) {
  return (node: HTMLElement) => listen(node, params);
}

function listen(node: HTMLElement, params: AnnotatableParams) {
  let timer: number | undefined;
  let origin = { x: 0, y: 0 };
  let pressed = false;
  const annotate = (event: Event) => {
    if (!params.line || !params.onAnnotate) return;
    event.preventDefault();
    event.stopPropagation();
    params.onAnnotate(params.line);
  };
  const stop = () => window.clearTimeout(timer);
  const down = (event: PointerEvent) => {
    pressed = false;
    if (event.pointerType === "mouse" || !params.onAnnotate) return;
    origin = { x: event.clientX, y: event.clientY };
    timer = window.setTimeout(() => {
      pressed = true;
      if (params.line) params.onAnnotate?.(params.line);
    }, LONG_PRESS_MS);
  };
  // A tap or long press for a note must not also select the section.
  const up = (event: PointerEvent) => {
    stop();
    if (pressed || params.annotating) event.stopPropagation();
  };
  const move = (event: PointerEvent) => {
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 8)
      stop();
  };
  const click = (event: MouseEvent) => {
    if (pressed) {
      pressed = false;
      event.preventDefault();
      event.stopPropagation();
    } else if (
      params.annotating &&
      !(event.target as Element).closest("button")
    ) {
      annotate(event);
    }
  };
  const menu = (event: MouseEvent) => {
    // A touch long press already opened the note.
    if (pressed) event.preventDefault();
    else {
      stop();
      annotate(event);
    }
  };
  node.addEventListener("pointerdown", down);
  node.addEventListener("pointermove", move);
  node.addEventListener("pointerup", up);
  node.addEventListener("pointercancel", stop);
  node.addEventListener("click", click);
  node.addEventListener("contextmenu", menu);
  return () => {
    stop();
    node.removeEventListener("pointerdown", down);
    node.removeEventListener("pointermove", move);
    node.removeEventListener("pointerup", up);
    node.removeEventListener("pointercancel", stop);
    node.removeEventListener("click", click);
    node.removeEventListener("contextmenu", menu);
  };
}
