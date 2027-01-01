export const PLAYER_MOTION = "hl-player-motion";

export interface PlayerGeometry {
  dock: Pick<DOMRect, "left" | "top" | "width" | "height">;
  width: number;
  height: number;
}

interface PlayerMotion {
  paint(progress: number): void;
  settle(to: number, velocity?: number): Promise<boolean>;
  clear(): void;
}

const motions = new WeakMap<HTMLElement, PlayerMotion>();
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function cancelPlayerMotion(full: HTMLElement): void {
  motions.get(full)?.clear();
}

export function measurePlayerDock(doc: Document, bar = doc.getElementById("player")): PlayerGeometry {
  const { clientWidth: width, clientHeight: height } = doc.documentElement;
  const dock = bar?.getBoundingClientRect();
  return {
    width: Math.max(1, width),
    height: Math.max(1, height),
    dock: dock?.width && dock.height ? dock : { left: 0, top: height - 96, width, height: 96 },
  };
}

export function commitsCompactPull(distance: number, velocity: number, farthest: number): boolean {
  return distance >= farthest * 0.78 && (distance >= 64 || (distance >= 24 && velocity > 0.45));
}

export function settleDuration(from: number, to: number, velocity: number): number {
  const direction = Math.sign(to - from);
  return clamp(108 + 182 * Math.abs(to - from) - 50 * clamp(direction * velocity, -0.6, 2), 90, 320);
}

/** A little resistance if the user reverses into the dock or gets close to the far edge. */
export function elasticPlayerProgress(distance: number, travel: number): number {
  const fraction = distance / travel;
  if (fraction < 0) return fraction / (3 - 13 * fraction);
  if (fraction > 0.8) return 1 - 0.2 * Math.exp(-(fraction - 0.8) / 0.2);
  return fraction;
}

function frameAt({ dock, width, height }: PlayerGeometry, progress: number): Keyframe {
  const remaining = 1 - progress;
  const scaleX = Math.max(0.06, 1 + remaining * (dock.width / width - 1));
  const scaleY = Math.max(0.06, 1 + remaining * (dock.height / height - 1));
  return {
    transform: `translate3d(${dock.left * remaining}px, ${dock.top * remaining}px, 0) scale(${scaleX}, ${scaleY})`,
    opacity: clamp(progress * 4, 0, 1),
  };
}

/** One owner, one measured rectangle and at most one write per animation frame. */
export function beginPlayerMotion(
  full: HTMLElement,
  from: number,
  geometry = measurePlayerDock(full.ownerDocument),
): PlayerMotion {
  cancelPlayerMotion(full);
  const doc = full.ownerDocument;
  const reduced = doc.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let progress = from;
  let frame = 0;
  let animation: Animation | undefined;
  let cleared = false;

  function apply(): void {
    if (!reduced) Object.assign(full.style, frameAt(geometry, progress));
  }

  const motion: PlayerMotion = {
    paint(next) {
      progress = next;
      if (cleared || reduced) return;
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; apply(); });
    },
    async settle(to, velocity = 0) {
      if (cleared) return false;
      cancelAnimationFrame(frame);
      frame = 0;
      if (reduced || Math.abs(to - progress) < 0.002) return true;
      const easing = to === 0 ? "cubic-bezier(.16,.84,.24,1)" : "cubic-bezier(.2,.78,.24,1)";
      animation = full.animate([frameAt(geometry, progress), frameAt(geometry, to)], {
        duration: settleDuration(progress, to, velocity), easing, fill: "forwards",
      });
      try {
        await animation.finished;
        return !cleared;
      } catch {
        return false;
      }
    },
    clear() {
      if (cleared) return;
      cleared = true;
      cancelAnimationFrame(frame);
      animation?.cancel();
      motions.delete(full);
      if (!reduced) {
        full.style.removeProperty("transform");
        full.style.removeProperty("transform-origin");
        full.style.removeProperty("opacity");
        full.classList.remove("drag-preview");
        doc.dispatchEvent(new CustomEvent(PLAYER_MOTION, { detail: false }));
      }
    },
  };

  motions.set(full, motion);
  if (!reduced) {
    full.classList.add("drag-preview");
    full.style.transformOrigin = "top left";
    apply();
    doc.dispatchEvent(new CustomEvent(PLAYER_MOTION, { detail: true }));
  }
  return motion;
}
