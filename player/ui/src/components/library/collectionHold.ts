// Keep the normal tap for opening the collection. Scrolling cancels the hold.
export function collectionHold(node: HTMLButtonElement, show: (node: HTMLButtonElement) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start: PointerEvent | undefined;

  function cancel() {
    clearTimeout(timer);
    start = undefined;
  }
  function open() {
    cancel();
    show(node);
  }
  function down(event: PointerEvent) {
    cancel();
    if (!event.isPrimary || event.button !== 0) return;
    start = event;
    timer = setTimeout(open, 480);
  }
  function move(event: PointerEvent) {
    if (start && Math.hypot(start.clientX - event.clientX, start.clientY - event.clientY) > 10) cancel();
  }
  function context(event: MouseEvent) {
    event.preventDefault();
    open();
  }
  node.addEventListener("pointerdown", down);
  node.addEventListener("pointermove", move);
  node.addEventListener("pointerup", cancel);
  node.addEventListener("pointercancel", cancel);
  node.addEventListener("pointerleave", cancel);
  node.addEventListener("contextmenu", context);
  return {
    update(next: typeof show) { show = next; },
    destroy() {
      cancel();
      node.removeEventListener("pointerdown", down);
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", cancel);
      node.removeEventListener("pointercancel", cancel);
      node.removeEventListener("pointerleave", cancel);
      node.removeEventListener("contextmenu", context);
    },
  };
}
