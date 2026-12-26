import { afterEach, describe, expect, it, vi } from "vitest";
import { collectionHold } from "./collectionHold";

function setup() {
  vi.useFakeTimers();
  const trigger = new EventTarget() as HTMLButtonElement;
  const show = vi.fn();
  const action = collectionHold(trigger, show);
  function pointer(type: string, y = 0) {
    trigger.dispatchEvent(Object.assign(new Event(type), {
      isPrimary: true, button: 0, clientX: 0, clientY: y,
    }));
  }
  pointer("pointerdown");
  return { action, pointer, show, trigger };
}

describe("collection actions", () => {
  afterEach(() => vi.useRealTimers());

  it("opens on hold and keeps the same menu after release", () => {
    const { pointer, show, trigger } = setup();
    vi.advanceTimersByTime(480);
    expect(show).toHaveBeenCalledWith(trigger);
    pointer("pointerup");
    vi.advanceTimersByTime(500);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it.each(["pointerup", "pointercancel", "pointerleave", "pointermove"])(
    "cancels a pending hold on %s", (type) => {
      const { pointer, show } = setup();
      pointer(type, 20);
      vi.advanceTimersByTime(500);
      expect(show).not.toHaveBeenCalled();
    },
  );

  it("cancels pending work and listeners when changing layouts", () => {
    const { pointer, show, action } = setup();
    action.destroy();
    pointer("pointerdown");
    vi.advanceTimersByTime(500);
    expect(show).not.toHaveBeenCalled();
  });

  it("uses the current collection for a context menu and cancels the timer", () => {
    const { action, show, trigger } = setup();
    const latest = vi.fn();
    action.update(latest);
    const event = new Event("contextmenu", { cancelable: true });
    trigger.dispatchEvent(event);
    vi.advanceTimersByTime(500);
    expect(event.defaultPrevented).toBe(true);
    expect(show).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });
});
