import { beginPlayerMotion, commitsCompactPull, elasticPlayerProgress, measurePlayerDock } from "./player-transition";

interface Gesture {
  id: number;
  x: number;
  y: number;
  geometry: ReturnType<typeof measurePlayerDock>;
  axis: "x" | "y";
  direction: number;
  travel: number;
  last: number;
  lastAt: number;
  velocity: number;
  farthest: number;
  motion?: ReturnType<typeof beginPlayerMotion>;
}

/** The dock's surface pulls inward; transport and seek controls keep their input. */
export function bindCompactDrag(bar: HTMLElement, open: (fromDrag?: boolean) => void): () => void {
  const doc = bar.ownerDocument;
  const view = doc.defaultView;
  const full = doc.getElementById("player-full");
  if (!view || !full) return () => {};
  let gesture: Gesture | undefined;
  let currentMotion: Gesture["motion"];
  let shieldUntil = 0;

  function down(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0 || gesture || full!.classList.contains("on")) return;
    const target = event.target as Element;
    // A new deliberate press must never inherit click suppression from a finished drag.
    shieldUntil = 0;
    if (target.closest('input,a,button,select,[role="slider"]') && !target.closest("#plartwrap,#pltitle")) return;
    const geometry = measurePlayerDock(doc, bar);
    const position = doc.documentElement.dataset.playerpos;
    const axis = position === "left" || position === "right" ? "x" : "y";
    const direction = position === "left" || position === "top" ? 1 : -1;
    const { dock, width, height } = geometry;
    const reach = position === "top" ? height - dock.top - dock.height
      : position === "left" ? width - dock.left - dock.width
      : position === "right" ? dock.left : dock.top;
    gesture = {
      id: event.pointerId, x: event.clientX, y: event.clientY, geometry, axis, direction,
      travel: Math.max(120, reach), last: 0, lastAt: event.timeStamp, velocity: 0, farthest: 0,
    };
  }

  function distance(event: PointerEvent, start: Gesture): number {
    const offset = start.axis === "y" ? event.clientY - start.y : event.clientX - start.x;
    return offset * start.direction;
  }

  function move(event: PointerEvent): void {
    const start = gesture;
    if (!start || start.id !== event.pointerId) return;
    const pulled = distance(event, start);
    if (!start.motion) {
      const cross = Math.abs(start.axis === "y" ? event.clientX - start.x : event.clientY - start.y);
      if (Math.max(Math.abs(pulled), cross) < 8) return;
      if (pulled <= 0 || cross > pulled || full!.classList.contains("on")) {
        gesture = undefined;
        return;
      }
      start.motion = currentMotion = beginPlayerMotion(full!, 0, start.geometry);
      try { bar.setPointerCapture(event.pointerId); } catch { /* pointer ended */ }
    }
    const elapsed = Math.max(1, event.timeStamp - start.lastAt);
    const sample = (pulled - start.last) / elapsed;
    start.velocity = elapsed > 80 ? 0 : 0.7 * sample + 0.3 * start.velocity;
    start.last = pulled;
    start.lastAt = event.timeStamp;
    start.farthest = Math.max(start.farthest, pulled);
    start.motion.paint(elasticPlayerProgress(pulled, start.travel));
    event.preventDefault();
  }

  function finish(event: PointerEvent, cancelled: boolean): void {
    const start = gesture;
    if (!start || start.id !== event.pointerId) return;
    gesture = undefined;
    const motion = start.motion;
    if (!motion) return;
    shieldUntil = performance.now() + 450;
    const pulled = cancelled ? start.last : distance(event, start);
    const velocity = cancelled || event.timeStamp - start.lastAt > 80 ? 0 : start.velocity;
    const commit = !cancelled && commitsCompactPull(pulled, velocity, start.farthest);
    motion.paint(elasticPlayerProgress(pulled, start.travel));
    if (bar.hasPointerCapture(event.pointerId)) bar.releasePointerCapture(event.pointerId);
    if (commit) open(true);
    void motion.settle(commit ? 1 : 0, velocity).finally(() => {
      motion.clear();
      if (currentMotion === motion) currentMotion = undefined;
    });
  }

  const up = (event: PointerEvent) => finish(event, false);
  const cancel = (event: PointerEvent) => finish(event, true);
  // Pointer-capture events bubble: a child losing its implicit capture (when the bar takes
  // capture on the first move) must not be read as the bar itself losing the drag.
  const lost = (event: PointerEvent) => { if (event.target === bar) cancel(event); };
  const reset = () => {
    const id = gesture?.id;
    gesture = undefined;
    if (id !== undefined && bar.hasPointerCapture(id)) bar.releasePointerCapture(id);
    currentMotion?.clear();
    currentMotion = undefined;
  };
  const click = (event: MouseEvent) => {
    if (event.detail === 0 || performance.now() >= shieldUntil) return;
    shieldUntil = 0;
    event.preventDefault();
    event.stopPropagation();
  };
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") reset(); };
  bar.addEventListener("pointerdown", down);
  view.addEventListener("pointermove", move, { passive: false });
  view.addEventListener("pointerup", up);
  view.addEventListener("pointercancel", cancel);
  view.addEventListener("resize", reset);
  view.addEventListener("blur", reset);
  view.addEventListener("keydown", escape);
  bar.addEventListener("lostpointercapture", lost);
  bar.addEventListener("click", click, true);
  return () => {
    reset();
    bar.removeEventListener("pointerdown", down);
    view.removeEventListener("pointermove", move);
    view.removeEventListener("pointerup", up);
    view.removeEventListener("pointercancel", cancel);
    view.removeEventListener("resize", reset);
    view.removeEventListener("blur", reset);
    view.removeEventListener("keydown", escape);
    bar.removeEventListener("lostpointercapture", lost);
    bar.removeEventListener("click", click, true);
  };
}
