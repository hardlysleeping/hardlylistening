/* Full-height gestures, as the host page binds them (`hlSwipeBind` in `web/index.html`).
 *
 * A swipe has to travel most of the way across the surface and stay on one axis, so reaching
 * for a control or scrolling cannot do it by accident. The numbers are the host's:
 *
 *  - a vertical swipe needs 42% of the viewport's height (the docked bar asks 18%, because a bar
 *    at the bottom cannot demand half a screen before it answers), a side swipe 34% of the width;
 *  - nothing is decided until the finger has moved 16 px;
 *  - the first movement past that slop picks the axis and the gesture never re-decides: one
 *    direction has to be 1.5x the other, or the axis is "none" and the gesture is a scroll or a
 *    slop, not a swipe;
 *  - a swipe that changed its mind and came back is not a swipe — it only counts when the final
 *    distance is at least 80% of the farthest it travelled;
 *  - the click that follows a committed swipe belongs to the swipe, so it is swallowed for
 *    450 ms rather than firing the row or button underneath.
 *
 * What the pointer handler does *not* do is prevent anything on `touchmove`. The host stops the
 * page scroll once a vertical swipe owns the gesture; here the gesture is always an addition to
 * a surface that already scrolls, so swallowing the default would only take scrolling away.
 *
 * Framework-free on purpose: `bindSwipe` is listener plumbing, and the decisions are pure
 * functions, so the rules can be tested without a DOM.
 */

export type SwipeAxis = "x" | "y" | "none";
export type SwipeDirection = "up" | "down" | "left" | "right";

export const SWIPE = {
  /** Fraction of the viewport height a vertical swipe must travel. */
  vertical: 0.42,
  /** Fraction of the viewport width a side swipe must travel. */
  side: 0.34,
  /** Pixels of movement before an axis is chosen at all. */
  slop: 16,
  /** How much more one direction has to be than the other before it owns the gesture. */
  dominance: 1.5,
} as const;

/** How long a committed swipe keeps swallowing the clicks that follow it. */
export const SWIPE_SHIELD_MS = 450;

/** A swipe that came back only 80% of the way is a change of mind, not a swipe. */
const COMEBACK = 0.8;

/** A gesture that starts on one of these belongs to the control, never to the surface. */
const INTERACTIVE = 'button,a,input,textarea,select,label,summary,[role="slider"]';

/** Which axis a movement of `dx`/`dy` owns, or `none` when it is neither. The slop is the
 * caller's business: this is only the dominance question. */
export function swipeAxis(dx: number, dy: number, dominance: number = SWIPE.dominance): SwipeAxis {
  if (Math.abs(dx) > Math.abs(dy) * dominance) return "x";
  if (Math.abs(dy) > Math.abs(dx) * dominance) return "y";
  return "none";
}

/** The direction a committed swipe of `dist` on `axis` was, in screen terms. */
export function swipeDirection(axis: SwipeAxis, dist: number): SwipeDirection | null {
  if (axis === "x") return dist < 0 ? "left" : "right";
  if (axis === "y") return dist < 0 ? "up" : "down";
  return null;
}

/** Pixels a swipe on `axis` has to travel in a viewport of `size`, in the same units as
 * `dist`. `vertical` is a fraction of the height, so a surface can ask for less. */
export function swipeThreshold(
  axis: SwipeAxis,
  size: { width: number; height: number },
  vertical: number = SWIPE.vertical,
): number {
  return axis === "x" ? size.width * SWIPE.side : size.height * vertical;
}

/** Whether a finished gesture is a swipe: on one axis, far enough, and not on its way back. */
export function committedSwipe(gesture: {
  axis: SwipeAxis;
  dist: number;
  farthest: number;
  threshold: number;
}): boolean {
  if (gesture.axis !== "x" && gesture.axis !== "y") return false;
  const travelled = Math.abs(gesture.dist);
  return travelled >= gesture.farthest * COMEBACK && travelled >= gesture.threshold;
}

export interface SwipeBindOptions {
  /** Fraction of the viewport height for a vertical swipe. Defaults to `SWIPE.vertical`. */
  threshold?: number;
  onVerticalMove?: (distance: number) => void;
  onVerticalEnd?: (distance: number, committed: boolean) => void;
}

interface Gesture {
  x: number;
  y: number;
  id: number;
  axis: SwipeAxis | null;
  dist: number;
  farthest: number;
}

function now(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}

function viewport(): { width: number; height: number } {
  if (typeof window === "undefined") return { width: 0, height: 0 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function startedOnControl(target: EventTarget | null): boolean {
  const el = target as Element | null;
  return !!(el && typeof el.closest === "function" && el.closest(INTERACTIVE));
}

/* One document listener serves every bound surface: a swipe that commits sets `shieldedUntil`,
 * and until then the capture-phase click is the swipe's, not the control's underneath. */
let shieldedUntil = 0;
let shieldHolds = 0;

function swallowClick(event: Event): void {
  if (now() >= shieldedUntil) return;
  event.stopPropagation();
  event.preventDefault();
}

function holdShield(doc: Document | null): void {
  if (!doc) return;
  if (shieldHolds === 0) doc.addEventListener("click", swallowClick, true);
  shieldHolds += 1;
}

function releaseShield(doc: Document | null): void {
  if (!doc || shieldHolds === 0) return;
  shieldHolds -= 1;
  if (shieldHolds === 0) doc.removeEventListener("click", swallowClick, true);
}

/**
 * Bind the surface's gestures. `handler` is called once per committed swipe, on release, with
 * the direction; anything that is not a swipe calls nothing. Returns `destroy()`.
 *
 * Pointer only, primary only, left button only: the surfaces are touch, pen and mouse. A press
 * that starts on a control is that control's, so no swipe can fire from a button press.
 */
export function bindSwipe(
  el: HTMLElement,
  handler: (direction: SwipeDirection) => void,
  options: SwipeBindOptions = {},
): () => void {
  const doc: Document | null = el.ownerDocument ?? null;
  let gesture: Gesture | null = null;

  function capturePointer(id: number): void {
    try {
      el.setPointerCapture?.(id);
    } catch {
      /* a pointer the browser no longer tracks has nothing to capture */
    }
  }

  function releasePointer(id: number): void {
    try {
      el.releasePointerCapture?.(id);
    } catch {
      /* as above: nothing held, nothing to release */
    }
  }

  function onDown(event: PointerEvent): void {
    gesture = null;
    if (!event.isPrimary || event.button > 0) return;
    if (startedOnControl(event.target) && !(options.onVerticalMove && (event.target as Element).closest("#pfclose"))) return;
    /* Capture keeps the gesture alive when the finger leaves the element, which it must to
       reach the threshold — without it the moves go to whatever is underneath. */
    gesture = {
      x: event.clientX,
      y: event.clientY,
      id: event.pointerId,
      axis: null,
      dist: 0,
      farthest: 0,
    };
  }

  function onMove(event: PointerEvent): void {
    const start = gesture;
    if (!start || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.axis) {
      if (Math.hypot(dx, dy) < SWIPE.slop) return;
      /* The first real movement decides the axis; the gesture never re-decides. */
      start.axis = swipeAxis(dx, dy);
      if (start.axis === "x" || start.axis === "y") capturePointer(event.pointerId);
    }
    if (start.axis === "none") return;
    start.dist = start.axis === "x" ? dx : dy;
    start.farthest = Math.max(start.farthest, Math.abs(start.dist));
    if (start.axis === "y") options.onVerticalMove?.(start.dist);
  }

  function onUp(event: PointerEvent): void {
    const start = gesture;
    if (!start || event.pointerId !== start.id) return;
    gesture = null;
    releasePointer(event.pointerId);
    if (start.axis !== "x" && start.axis !== "y") return;

    const dist = start.axis === "x" ? event.clientX - start.x : event.clientY - start.y;
    const threshold = swipeThreshold(start.axis, viewport(), options.threshold);
    const committed = committedSwipe({ axis: start.axis, dist, farthest: start.farthest, threshold });
    if (start.axis === "y" && options.onVerticalEnd) {
      if (Math.abs(dist) > SWIPE.slop) shieldedUntil = now() + SWIPE_SHIELD_MS;
      options.onVerticalEnd(dist, committed && dist > 0);
      return;
    }
    if (!committed) return;

    const direction = swipeDirection(start.axis, dist);
    if (!direction) return;
    shieldedUntil = now() + SWIPE_SHIELD_MS;
    handler(direction);
  }

  function onCancel(event: PointerEvent): void {
    // `lostpointercapture` bubbles: a child releasing its implicit capture when the surface
    // takes over must not cancel the gesture.
    if (event.type === "lostpointercapture" && event.target !== el) return;
    if (gesture && gesture.id === event.pointerId) {
      if (gesture.axis === "y") options.onVerticalEnd?.(gesture.dist, false);
      gesture = null;
    }
  }

  holdShield(doc);
  el.addEventListener("pointerdown", onDown, { passive: true });
  el.addEventListener("pointermove", onMove, { passive: true });
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onCancel);
  el.addEventListener("lostpointercapture", onCancel);

  return () => {
    gesture = null;
    el.removeEventListener("pointerdown", onDown);
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", onUp);
    el.removeEventListener("pointercancel", onCancel);
    el.removeEventListener("lostpointercapture", onCancel);
    releaseShield(doc);
  };
}
