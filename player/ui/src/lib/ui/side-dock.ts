/** Only observe the vertical band occupied by the player. The original row
 * height stays in flow so crossing the edge never scrolls the next row. */
export function avoidSideDock(shell: HTMLElement, player: HTMLElement, left: boolean) {
  const cells = [
    ".songgrid > *", ".plgrid > *", ".covergrid > *", ".songtable > .songrow",
    ".artist-list > .artist-tile", ".activity-row", ".pins-pop", ".libbar", ".liblayout",
    ".libfilters", ".hero", ".sheet.inline .sheet-body > *", ".library-header",
  ].join(",");
  let band: IntersectionObserver;
  const shifted = new Set<HTMLElement>();
  function restore(node: HTMLElement) {
    if (!shifted.delete(node)) return;
    node.removeAttribute("data-beside-player");
    for (const name of ["--dock-width", "--dock-x", "--dock-height", "--dock-art"]) node.style.removeProperty(name);
  }
  function refresh() {
    band?.disconnect();
    shifted.forEach(restore);
    const dock = player.getBoundingClientRect();
    if (!dock.height) return;
    band = new IntersectionObserver(entries => {
      const changes = [];
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        if (!entry.isIntersecting) { changes.push(() => restore(node)); continue; }
        const parent = node.parentElement;
        if (!parent || shifted.has(node)) continue;
        const box = node.getBoundingClientRect();
        const grid = parent.matches(".songgrid,.plgrid,.covergrid");
        const area = grid ? parent.getBoundingClientRect() : box;
        const inset = left ? dock.right + 8 - area.left : area.right - dock.left + 8;
        if (inset <= 0 || !box.width || !box.height) continue;
        // Redistribute only this row's columns. Use the grid's actual gap,
        // including when the final row contains fewer cards.
        const gap = grid ? parseFloat(getComputedStyle(parent).columnGap) || 0 : 0;
        const columns = Math.max(1, Math.round((area.width + gap) / (box.width + gap)));
        const index = Math.round((box.left - area.left) / (box.width + gap));
        const loss = inset / columns;
        const artHeight = grid && node.matches(".songcard")
          ? node.querySelector(":scope > .thumb")?.getBoundingClientRect().height : 0;
        changes.push(() => {
          shifted.add(node);
          if (artHeight) node.style.setProperty("--dock-art", artHeight + "px");
          node.dataset.besidePlayer = left ? "left" : "right";
          node.style.setProperty("--dock-width", (box.width - loss) + "px");
          node.style.setProperty("--dock-x", ((left ? inset : 0) - index * loss) + "px");
          node.style.setProperty("--dock-height", box.height + "px");
        });
      }
      changes.forEach(change => change());
    }, {rootMargin: `${-Math.floor(dock.top)}px 0px ${Math.ceil(dock.bottom) - innerHeight}px 0px`});
    shell.querySelectorAll(cells).forEach(node => band.observe(node));
  }
  let frame = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; refresh(); });
  }
  const resize = new ResizeObserver(schedule);
  resize.observe(player);
  const mutation = new MutationObserver(records => {
    if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n =>
      n instanceof Element && (n.matches(cells) || n.querySelector(cells))))) schedule();
  });
  mutation.observe(shell, {childList:true, subtree:true});
  window.addEventListener("resize", schedule);
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", schedule);
    resize.disconnect();
    mutation.disconnect();
    band?.disconnect();
    shifted.forEach(restore);
  };
}
