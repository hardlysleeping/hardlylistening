const listeners = new WeakMap<Element, (near: boolean) => void>();
let observer: IntersectionObserver | undefined;

/** Share one observer across the song rows, including rows reused by a sort. */
export function observeArtwork(node: Element, update: (near: boolean) => void) {
  if (typeof IntersectionObserver === "undefined") {
    update(true);
    return;
  }

  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
  }, { rootMargin: "240px" });
  const activeObserver = observer;
  listeners.set(node, update);
  activeObserver.observe(node);
  return {
    destroy() {
      activeObserver.unobserve(node);
      listeners.delete(node);
    },
  };
}
