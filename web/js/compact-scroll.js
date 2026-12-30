// Both clients scroll the document. Ignore queue/list scrolling, rubber-band
// overscroll and small reversals while a finger settles.
(() => {
  let anchor = Math.max(0, window.scrollY);
  let frame = 0;
  function update() {
    frame = 0;
    const bar = document.getElementById("player");
    const y = Math.max(0, Math.min(window.scrollY, document.documentElement.scrollHeight - innerHeight));
    if (!bar?.classList.contains("on") || document.body.classList.contains("fullplayer")) {
      anchor = y;
      return;
    }
    if (y > 4 && Math.abs(y - anchor) < 14) return;
    const shrink = y > 4 && y > anchor && !bar.classList.contains("queue-shown")
      && !bar.querySelector("#plseek:focus-visible");
    anchor = y;
    bar.classList.toggle("compact-reduced", shrink);
  }
  window.addEventListener("scroll", () => {
    if (!frame) frame = requestAnimationFrame(update);
  }, {passive:true});
  document.addEventListener("click", event => {
    if (event.target.closest?.("#qgrip")) document.getElementById("player")?.classList.remove("compact-reduced");
  }, true);
})();
