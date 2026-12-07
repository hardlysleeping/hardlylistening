import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bindSwipe,
  committedSwipe,
  SWIPE,
  swipeAxis,
  swipeDirection,
  swipeThreshold,
  type SwipeDirection,
} from "./swipe";

type Listener = (event: unknown) => void;

/** The smallest thing `bindSwipe` needs: five listener slots and a pointer capture pair. */
interface FakeElement {
  readonly listeners: Map<string, Set<Listener>>;
  addEventListener(type: string, fn: Listener): void;
  removeEventListener(type: string, fn: Listener): void;
  fire(type: string, event: Record<string, unknown>): void;
  setPointerCapture(id: number): void;
  releasePointerCapture(id: number): void;
}

function fakeElement(): FakeElement {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    fire(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    setPointerCapture() {},
    releasePointerCapture() {},
  };
}

const VIEWPORT = { width: 400, height: 800 };
const globals = globalThis as unknown as { window?: unknown };
const hadWindow = "window" in globals;
const originalWindow = globals.window;

/** `bindSwipe` reads the viewport on release, so the node test supplies one. */
beforeAll(() => {
  globals.window = { innerWidth: VIEWPORT.width, innerHeight: VIEWPORT.height };
});

afterAll(() => {
  if (hadWindow) globals.window = originalWindow;
  else delete globals.window;
});

function pointer(x: number, y: number, extra: Record<string, unknown> = {}) {
  return { isPrimary: true, button: 0, pointerId: 1, clientX: x, clientY: y, ...extra };
}

describe("swipeAxis", () => {
  it("picks the vertical axis for an up or down movement", () => {
    expect(swipeAxis(0, -120)).toBe("y");
    expect(swipeAxis(0, 120)).toBe("y");
  });

  it("picks the side axis for a left or right movement", () => {
    expect(swipeAxis(-120, 0)).toBe("x");
    expect(swipeAxis(120, 0)).toBe("x");
  });

  it("is none when neither direction is 1.5x the other", () => {
    /* A diagonal is a scroll, not a swipe — the host refuses to guess. */
    expect(swipeAxis(100, 100)).toBe("none");
    expect(swipeAxis(150, 110)).toBe("none");
    expect(swipeAxis(0, 0)).toBe("none");
  });

  it("leaves a movement just past the dominance to the larger axis", () => {
    expect(swipeAxis(100, 60)).toBe("x");
    expect(swipeAxis(60, 100)).toBe("y");
  });
});

describe("swipeThreshold", () => {
  it("asks a vertical swipe for 42% of the height and a side swipe for 34% of the width", () => {
    expect(swipeThreshold("y", VIEWPORT)).toBeCloseTo(VIEWPORT.height * SWIPE.vertical);
    expect(swipeThreshold("x", VIEWPORT)).toBeCloseTo(VIEWPORT.width * SWIPE.side);
  });

  it("takes the docked bar's smaller fraction for a vertical swipe only", () => {
    expect(swipeThreshold("y", VIEWPORT, 0.18)).toBeCloseTo(144);
    expect(swipeThreshold("x", VIEWPORT, 0.18)).toBeCloseTo(136);
  });
});

describe("committedSwipe", () => {
  const threshold = 100;

  it("commits a swipe that went far enough and stayed there", () => {
    expect(committedSwipe({ axis: "y", dist: -400, farthest: 400, threshold })).toBe(true);
    expect(committedSwipe({ axis: "x", dist: 200, farthest: 200, threshold })).toBe(true);
  });

  it("refuses a swipe that came back: 80% of the farthest is the line", () => {
    /* Travelled 300, ended at 230: a change of mind, and the host agrees. */
    expect(committedSwipe({ axis: "y", dist: -230, farthest: 300, threshold })).toBe(false);
    expect(committedSwipe({ axis: "y", dist: -240, farthest: 300, threshold })).toBe(true);
  });

  it("refuses a swipe that is too short", () => {
    expect(committedSwipe({ axis: "y", dist: -99, farthest: 99, threshold })).toBe(false);
    expect(committedSwipe({ axis: "y", dist: 0, farthest: 0, threshold })).toBe(false);
  });

  it("refuses an axis of none", () => {
    expect(committedSwipe({ axis: "none", dist: -900, farthest: 900, threshold })).toBe(false);
  });
});

describe("swipeDirection", () => {
  it("reads the sign as a screen direction", () => {
    expect(swipeDirection("y", -10)).toBe("up");
    expect(swipeDirection("y", 10)).toBe("down");
    expect(swipeDirection("x", -10)).toBe("left");
    expect(swipeDirection("x", 10)).toBe("right");
    expect(swipeDirection("none", -10)).toBe(null);
  });
});

describe("bindSwipe", () => {
  it("calls the handler once with the direction of a committed swipe", () => {
    const el = fakeElement();
    const seen: SwipeDirection[] = [];
    const destroy = bindSwipe(el as unknown as HTMLElement, (dir) => seen.push(dir), {
      threshold: 0.18,
    });

    el.fire("pointerdown", pointer(200, 780));
    el.fire("pointermove", pointer(200, 700));
    el.fire("pointermove", pointer(200, 500));
    el.fire("pointerup", pointer(200, 500));

    expect(seen).toEqual(["up"]);
    destroy();
  });

  it("does nothing for a swipe that never reached the threshold", () => {
    const el = fakeElement();
    const seen: SwipeDirection[] = [];
    const destroy = bindSwipe(el as unknown as HTMLElement, (dir) => seen.push(dir));

    /* 20 px passes the slop and picks the axis; 42% of 800 is 336, so it is not a swipe. */
    el.fire("pointerdown", pointer(200, 400));
    el.fire("pointermove", pointer(200, 380));
    el.fire("pointerup", pointer(200, 380));

    expect(seen).toEqual([]);
    destroy();
  });

  it("does nothing for a gesture that started on a button", () => {
    const el = fakeElement();
    const seen: SwipeDirection[] = [];
    const destroy = bindSwipe(el as unknown as HTMLElement, (dir) => seen.push(dir), {
      threshold: 0.18,
    });

    const button = { closest: (selector: string) => (selector.includes("button") ? button : null) };
    el.fire("pointerdown", { ...pointer(200, 780), target: button });
    el.fire("pointermove", pointer(200, 500));
    el.fire("pointerup", pointer(200, 500));

    expect(seen).toEqual([]);
    destroy();
  });

  it("does nothing for a drag across the surface that is on neither axis", () => {
    const el = fakeElement();
    const seen: SwipeDirection[] = [];
    const destroy = bindSwipe(el as unknown as HTMLElement, (dir) => seen.push(dir), {
      threshold: 0.18,
    });

    el.fire("pointerdown", pointer(200, 600));
    el.fire("pointermove", pointer(300, 700));
    el.fire("pointerup", pointer(300, 700));

    expect(seen).toEqual([]);
    destroy();
  });

  it("removes every listener it added", () => {
    const el = fakeElement();
    const destroy = bindSwipe(el as unknown as HTMLElement, () => {});
    destroy();

    for (const listeners of el.listeners.values()) expect(listeners.size).toBe(0);
  });
});