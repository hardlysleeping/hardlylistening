<script lang="ts">
  /* Album-art change on a natural advance (end of a song, not a manual skip): the old cover
   * pixelates and tears away in slanted slices as the new cover resolves from blocks and wide
   * slices into sharp art. Glitch and pixellate share one 640 ms progress curve. */
  interface Props {
    src: string;
    natural: boolean;
    enabled: boolean;
  }
  let { src, natural, enabled }: Props = $props();
  let canvas = $state<HTMLCanvasElement>();
  let transitioning = $state(false);

  let previousSrc = "";
  let currentTransition: { from: string; to: string; started: number } | null = null;

  const cache = new Map<string, HTMLImageElement>();
  function load(url: string): HTMLImageElement | null {
    if (!url) return null;
    let image = cache.get(url);
    if (!image) {
      image = new Image();
      image.decoding = "async";
      image.src = url;
      cache.set(url, image);
      if (cache.size > 12) cache.delete(cache.keys().next().value!);
    }
    return image.complete && image.naturalWidth > 1 ? image : null;
  }

  $effect(() => {
    const next = src;
    const wasNatural = natural;
    const on = enabled;
    if (!next) return;
    if (!previousSrc) { previousSrc = next; return; }
    if (next === previousSrc) return;
    const from = previousSrc;
    previousSrc = next;
    if (!on || !wasNatural || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      currentTransition = null;
      transitioning = false;
      return;
    }
    // Warm both images, then start the transition once they can be drawn.
    const oldImage = load(from);
    const newImage = load(next);
    if (!oldImage || !newImage) {
      const wait = setInterval(() => {
        const a = load(from), b = load(next);
        if (a && b) {
          clearInterval(wait);
          currentTransition = { from, to: next, started: performance.now() };
          transitioning = true;
        } else if (!a || !b) {
          // Give up after a couple of seconds if one cover never arrives.
          if (performance.now() - startedAt > 2200) { clearInterval(wait); }
        }
      }, 40);
      const startedAt = performance.now();
      return () => clearInterval(wait);
    }
    currentTransition = { from, to: next, started: performance.now() };
    transitioning = true;
  });

  $effect(() => {
    if (!transitioning) return;
    const el = canvas;
    if (!el) return;
    const g = el.getContext("2d");
    if (!g) return;
    const off = document.createElement("canvas");
    const offCtx = off.getContext("2d");
    if (!offCtx) return;
    let raf = 0;
    const DURATION = 640;

    const draw = (now: number) => {
      raf = 0;
      const transition = currentTransition;
      if (!transition) { transitioning = false; return; }
      const p = Math.min(1, (now - transition.started) / DURATION);
      const cssW = el.clientWidth, cssH = el.clientHeight;
      if (!cssW || !cssH) { raf = requestAnimationFrame(draw); return; }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(cssW * dpr));
      const h = Math.max(1, Math.round(cssH * dpr));
      if (el.width !== w) el.width = w;
      if (el.height !== h) el.height = h;
      const old = load(transition.from);
      const fresh = load(transition.to);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, w, h);
      if (!old && !fresh) { transitioning = false; return; }

      // Pixellate grows early, peaks mid-transition, then resolves to sharp.
      const block = 1 + Math.round(15 * Math.sin(Math.PI * Math.min(1, p * 1.25)) * (0.35 + 0.65 * p));
      const glitch = p < 0.45
        ? Math.sin((p / 0.45) * Math.PI * 0.5)
        : Math.max(0, 1 - (p - 0.45) / 0.55);
      const img = p < 0.42 ? old ?? fresh : fresh ?? old;
      if (!img) { raf = requestAnimationFrame(draw); return; }

      const smallW = Math.max(2, Math.ceil(w / block));
      const smallH = Math.max(2, Math.ceil(h / block));
      if (off.width !== smallW) off.width = smallW;
      if (off.height !== smallH) off.height = smallH;
      offCtx.imageSmoothingEnabled = true;
      // cover crop into the small buffer
      const aspect = img.naturalWidth / img.naturalHeight;
      const boxAspect = smallW / smallH;
      let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
      if (aspect > boxAspect) { sw = img.naturalHeight * boxAspect; sx = (img.naturalWidth - sw) / 2; }
      else { sh = img.naturalWidth / boxAspect; sy = (img.naturalHeight - sh) / 2; }
      offCtx.clearRect(0, 0, smallW, smallH);
      offCtx.drawImage(img, sx, sy, sw, sh, 0, 0, smallW, smallH);

      g.imageSmoothingEnabled = false;
      const slices = 7;
      const sliceH = h / slices;
      const frame = Math.floor(p * 16);
      for (let slice = 0; slice < slices; slice += 1) {
        const rnd = Math.abs(Math.sin((slice + 1) * 91.7 + frame * 37.3) * 43758.5453) % 1;
        const shift = (rnd - 0.5) * 60 * glitch * dpr;
        const y = slice * sliceH;
        // RGB split: red and cyan plates drift opposite ways over the slice.
        const split = 10 * glitch * dpr;
        g.globalAlpha = 0.58;
        g.globalCompositeOperation = "screen";
        g.fillStyle = "rgb(255, 40, 70)";
        g.fillRect(0, y, w, sliceH);
        g.fillStyle = "rgb(40, 235, 255)";
        g.fillRect(0, y, w, sliceH);
        g.globalCompositeOperation = "source-over";
        g.globalAlpha = glitch > 0.05 ? (rnd > glitch * 0.9 ? 1 - glitch * 0.55 : 0.86) : 1;
        g.drawImage(off, 0, 0, smallW, smallH, shift - split, y, w, sliceH);
        // The red/cyan plates are mixed by drawing the source twice more with offset and low alpha.
        if (glitch > 0.05) {
          g.globalAlpha = 0.35 * glitch;
          g.drawImage(off, 0, 0, smallW, smallH, shift + split * 1.6, y, w, sliceH);
          g.globalCompositeOperation = "lighter";
          g.drawImage(off, 0, 0, smallW, smallH, shift + split, y, w, sliceH);
          g.globalCompositeOperation = "source-over";
        }
      }
      g.globalAlpha = 1;
      // faint scan lines while glitching
      if (glitch > 0.02) {
        g.fillStyle = `rgba(0,0,0,${0.12 * glitch})`;
        for (let y = 0; y < h; y += 3 * dpr) g.fillRect(0, y, w, Math.max(1, dpr * 0.6));
      }
      if (p >= 1) {
        transitioning = false;
        currentTransition = null;
        return;
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => { if (raf) cancelAnimationFrame(raf); };
  });
</script>

{#if transitioning}
  <canvas bind:this={canvas} class="glitch-art art-transition" aria-hidden="true"></canvas>
{/if}
