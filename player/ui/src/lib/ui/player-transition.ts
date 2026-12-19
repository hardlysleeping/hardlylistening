/** The expanded surface starts and ends at the dock's actual bounds. */
export function playerFrame(full: HTMLElement, progress: number): Keyframe {
  const dock = full.ownerDocument.getElementById("player");
  const bounds = dock?.getBoundingClientRect();
  const width = full.offsetWidth || innerWidth;
  const height = full.offsetHeight || innerHeight;
  const p = Math.max(0, Math.min(1, progress));
  const remaining = 1 - p;
  const x = (bounds?.left ?? 0) * remaining;
  const y = (bounds?.top ?? height - 96) * remaining;
  const scale = p + remaining * ((bounds?.width ?? width) / width);
  const clippedBottom = Math.max(0, height - (bounds?.height ?? 96) / scale) * remaining;
  return {
    transformOrigin: "top left",
    transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`,
    clipPath: `inset(0 0 ${clippedBottom}px 0 round ${14 * remaining}px)`,
    opacity: Math.min(1, .15 + 3 * p),
  };
}

export function paintPlayerFrame(full: HTMLElement, progress: number): void {
  Object.assign(full.style, playerFrame(full, progress));
}

export function clearPlayerFrame(full: HTMLElement): void {
  for (const property of ["clip-path", "transform", "transform-origin", "opacity"]) full.style.removeProperty(property);
}

export async function settlePlayer(full: HTMLElement, from: number, to: number): Promise<void> {
  const animation = full.animate([playerFrame(full, from), playerFrame(full, to)], {
    duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280,
    easing: "cubic-bezier(.22,.8,.25,1)",
    fill: "forwards",
  });
  try { await animation.finished; } catch { /* the view was removed */ }
  finally {
    animation.cancel();
    paintPlayerFrame(full, to);
  }
}
