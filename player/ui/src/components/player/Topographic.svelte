<script lang="ts">
  /* Topographic contour lines: two octaves of drifting value noise on an 8 px grid, contoured
   * with marching squares. Every fifth level is heavier. It runs only while `active && animate`
   * and the page is visible, at ~30 fps; reduced motion draws one still frame. */
  interface Props {
    active?: boolean;
    animate?: boolean;
    className?: string;
  }
  let { active = true, animate = true, className = "" }: Props = $props();
  let canvas = $state<HTMLCanvasElement>();

  function hash(x: number, y: number): number {
    const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return value - Math.floor(value);
  }

  function smooth(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  function noise(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const a = hash(xi, yi);
    const b = hash(xi + 1, yi);
    const c = hash(xi, yi + 1);
    const d = hash(xi + 1, yi + 1);
    const u = smooth(xf);
    const v = smooth(yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  function field(x: number, y: number, t: number): number {
    return 0.65 * noise(x + t, y - 0.6 * t) + 0.35 * noise(2.1 * x - 0.8 * t, 2.1 * y + 7);
  }

  $effect(() => {
    const el = canvas;
    if (!el || !active) return;
    const g = el.getContext("2d");
    if (!g) return;
    const LEVELS = 14;
    const SCALE = 90;
    const CELL = 8;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let time = 0;
    let last = 0;
    let raf = 0;
    let stopped = false;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");

    const draw = (advance: number): void => {
      if (!width || !height) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, width, height);
      const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#58d3a8";
      g.strokeStyle = accent;
      g.lineCap = "round";
      const cols = Math.ceil(width / CELL) + 1;
      const rows = Math.ceil(height / CELL) + 1;
      const values = new Float32Array(cols * rows);
      const t = advance * time * 0.12;
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < cols; x += 1) {
          values[y * cols + x] = field((x * CELL) / SCALE, (y * CELL) / SCALE, t);
        }
      }
      for (let level = 0; level < LEVELS; level += 1) {
        const threshold = 0.18 + 0.64 * (level / (LEVELS + 1));
        const heavy = level % 5 === 0;
        g.globalAlpha = heavy ? 0.85 : 0.45;
        g.lineWidth = heavy ? 1.4 : 0.65;
        g.beginPath();
        for (let y = 0; y < rows - 1; y += 1) {
          for (let x = 0; x < cols - 1; x += 1) {
            const a = values[y * cols + x]!;
            const b = values[y * cols + x + 1]!;
            const c = values[(y + 1) * cols + x + 1]!;
            const d = values[(y + 1) * cols + x]!;
            const cross = (v1: number, v2: number) => (threshold - v1) / ((v2 - v1) || 1e-9);
            const points: [number, number][] = [];
            if ((a >= threshold) !== (b >= threshold)) points.push([(x + cross(a, b)) * CELL, y * CELL]);
            if ((b >= threshold) !== (c >= threshold)) points.push([(x + 1) * CELL, (y + cross(b, c)) * CELL]);
            if ((d >= threshold) !== (c >= threshold)) points.push([(x + cross(d, c)) * CELL, (y + 1) * CELL]);
            if ((a >= threshold) !== (d >= threshold)) points.push([x * CELL, (y + cross(a, d)) * CELL]);
            if (points.length === 2) {
              g.moveTo(points[0]![0], points[0]![1]);
              g.lineTo(points[1]![0], points[1]![1]);
            } else if (points.length === 4) {
              g.moveTo(points[0]![0], points[0]![1]);
              g.lineTo(points[1]![0], points[1]![1]);
              g.moveTo(points[2]![0], points[2]![1]);
              g.lineTo(points[3]![0], points[3]![1]);
            }
          }
        }
        g.stroke();
      }
      g.globalAlpha = 1;
    };

    const schedule = (): void => {
      if (stopped || document.hidden || reduced.matches || !active || !animate) return;
      timer = setTimeout(() => {
        if (stopped || document.hidden) return;
        const now = performance.now();
        time += Math.min(0.08, (now - last) / 1000);
        last = now;
        draw(1);
        schedule();
      }, 1000 / 30);
    };

    const measure = (): void => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      width = rect.width;
      height = rect.height;
      const bw = Math.max(1, Math.round(width * dpr));
      const bh = Math.max(1, Math.round(height * dpr));
      if (el.width !== bw) el.width = bw;
      if (el.height !== bh) el.height = bh;
      draw(1);
    };

    const restart = (): void => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      if (stopped) return;
      if (document.hidden) return;
      draw(1);
      if (!reduced.matches && active && animate) {
        last = performance.now();
        schedule();
      }
    };

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const onMotion = () => restart();
    const onVisibility = () => restart();
    reduced.addEventListener?.("change", onMotion);
    document.addEventListener("visibilitychange", onVisibility);
    measure();
    restart();
    return () => {
      stopped = true;
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      observer.disconnect();
      reduced.removeEventListener?.("change", onMotion);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });
</script>

<canvas bind:this={canvas} class={`topographic ${className}`.trim()} aria-hidden="true"></canvas>

<style>
  .topographic { display: block; width: 100%; height: 100%; }
</style>
