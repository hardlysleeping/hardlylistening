import type { Library } from "../library/store.svelte";

type Request = { library?: Pick<Library, "rememberCover">; id?: string } | undefined;
const pending = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;

// One observer for the entire list. A sorted or filtered row can acquire a
// different song without remounting, so replace its outstanding request too.
export function visibleCover(node: HTMLElement, request: Request) {
  function destroy() {
    pending.delete(node);
    observer?.unobserve(node);
  }

  function update(next: Request) {
    destroy();
    const { library, id } = next ?? {};
    if (!library?.rememberCover || !id) return;
    const load = () => {
      destroy();
      void library.rememberCover(id).catch(() => null);
    };
    if (typeof IntersectionObserver === "undefined") return load();
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) pending.get(entry.target)?.();
      }
    });
    pending.set(node, load);
    observer.observe(node);
  }

  update(request);
  return { update, destroy };
}
