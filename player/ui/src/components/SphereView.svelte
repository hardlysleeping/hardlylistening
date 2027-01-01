<script lang="ts">
  /* Experimental 3D sphere page: every artist, album or song as a circular icon on a turning
   * Fibonacci-lattice sphere. Inspired by SwiftUI Blocks' Icon Cloud Sphere; the geometry lives
   * in `lib/ui/sphere.ts`. Motion only runs while the sphere is settling, being dragged or
   * idling without a selection — it stops for Reduce Motion and when the page is hidden. */
  import { untrack } from "svelte";
  import type { Library } from "../lib/library/store.svelte";
  import {
    SPHERE_RATE, SPHERE_SPEED, axisForTranslation, centering, coastAngle, dragRotation,
    fibonacciPoints, hit, identity, multiply, normalize, fromAxisAngle, placements, sphereRadius,
    type Quat, type SpherePlacement, type Vec3,
  } from "../lib/ui/sphere";

  let { library, onback }: { library: Library; onback: () => void } = $props();

  const VARIANTS = [
    { id: "artists", label: "Artists" },
    { id: "albums", label: "Albums" },
    { id: "songs", label: "Songs" },
  ] as const;
  type Variant = (typeof VARIANTS)[number]["id"];

  interface SphereItem {
    id: string;
    title: string;
    coverArt?: string;
    coverUrl: string;
    hue: number;
    color: string;
    tint: string;
    stroke: string;
  }

  const MAX_COVERS = 140;

  let variantIndex = $state(0);
  const variant = $derived(VARIANTS[variantIndex]!.id as Variant);
  const variantLabel = $derived(VARIANTS[variantIndex]!.label);
  let liveTitle = $state("");

  function hueOf(text: string): number {
    let hue = 0;
    for (const character of String(text || "")) hue = (hue * 31 + character.codePointAt(0)!) % 360;
    return hue;
  }

  function initialsOf(text: string): string {
    return String(text || "?")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word[0] ?? "")
      .join("")
      .toUpperCase() || "?";
  }

  function makeItem(id: string, title: string, coverArt: string | undefined): SphereItem {
    const hue = hueOf(title || id);
    const color = `hsl(${hue} 68% 64%)`;
    return {
      id,
      title,
      coverArt,
      coverUrl: (coverArt && library.covers[coverArt]) || "",
      hue,
      color,
      tint: `hsl(${hue} 68% 58% / 0.18)`,
      stroke: `hsl(${hue} 68% 64% / 0.45)`,
    };
  }

  const items = $derived.by<SphereItem[]>(() => {
    if (variant === "artists") {
      return library.artists.map((artist) => makeItem(`artist:${artist.id}`, artist.name, artist.coverArt));
    }
    if (variant === "albums") {
      return library.albums.map((album) => makeItem(`album:${album.id}`, album.name, album.coverArt));
    }
    return library.songs.map((song) => makeItem(`song:${song.id}`, song.title, song.coverArt || song.albumId));
  });

  // Load the active wall lazily when it has not been visited yet.
  $effect(() => {
    if (variant === "artists" && !library.artists.length && library.ready) void library.loadArtists();
    else if (variant === "albums" && !library.albums.length && library.ready) void library.loadAlbums({ reset: false });
    else if (variant === "songs" && !library.songs.length && library.ready) void library.loadSongs();
  });

  // Resolve covers for the visible sphere; the rest keep their initial circles, no network burst.
  $effect(() => {
    const seen = new Set<string>();
    for (const item of items) {
      if (!item.coverArt || library.covers[item.coverArt] || seen.has(item.coverArt)) continue;
      seen.add(item.coverArt);
      if (seen.size > MAX_COVERS) break;
      void library.rememberCover?.(item.coverArt);
    }
  });

  let canvas = $state<HTMLCanvasElement>();
  let width = 0;
  let height = 0;
  let dpr = 1;
  let reduceMotion = false;
  let selected: string | null = null;
  let dragging = false;
  let raf = 0;
  let lastPaint = 0;
  let points: Vec3[] = [];
  let pointsFor = -1;
  let lastPlacements: SpherePlacement[] = [];
  let lastSymbolSize = 44;

  const motion: { base: Quat; started: number; axis: Vec3; angle: number; idleSpeed: number } = {
    base: identity(),
    started: 0,
    axis: [0, 1, 0],
    angle: 0,
    idleSpeed: 0,
  };

  const images = new Map<string, { img: HTMLImageElement; ready: boolean; pending: boolean }>();

  function imageFor(url: string) {
    let entry = images.get(url);
    if (!entry) {
      entry = { img: new Image(), ready: false, pending: false };
      images.set(url, entry);
    }
    if (!entry.ready && !entry.pending) {
      entry.pending = true;
      const loaded = entry;
      entry.img.decoding = "async";
      entry.img.onload = () => {
        loaded.ready = true;
        loaded.pending = false;
        repaint();
      };
      entry.img.onerror = () => { loaded.pending = false; };
      entry.img.src = url;
    }
    return entry;
  }

  function symbolSize(): number {
    const count = items.length;
    const base = count <= 24 ? 56 : count > 140 ? 26 : count > 80 ? 32 : count > 40 ? 38 : 44;
    return width ? Math.min(base, Math.max(24, width * 0.18)) : base;
  }

  function rotationAt(now: number): Quat {
    const elapsed = Math.max(0, (now - motion.started) / 1000);
    if (!motion.angle && !motion.idleSpeed) return motion.base;
    const eased = fromAxisAngle(motion.axis, motion.angle * (1 - Math.exp(-SPHERE_RATE * elapsed)));
    const idle = fromAxisAngle([0, 1, 0], motion.idleSpeed * elapsed);
    return normalize(multiply(idle, multiply(eased, motion.base)));
  }

  function idleSpeedFor(): number {
    return selected === null && !dragging && !reduceMotion ? SPHERE_SPEED : 0;
  }

  function restart(idle = idleSpeedFor()): void {
    const now = performance.now();
    motion.base = rotationAt(now);
    motion.started = now;
    motion.axis = [0, 1, 0];
    motion.angle = 0;
    motion.idleSpeed = idle;
  }

  function needsFrames(now: number): boolean {
    if (dragging) return true;
    if (reduceMotion) return false;
    if (selected === null) return true;
    return motion.angle !== 0 && (now - motion.started) / 1000 < 2.5;
  }

  function ensureLoop(): void {
    if (raf || !canvas || document.hidden) return;
    raf = requestAnimationFrame(frame);
  }

  function frame(now: number): void {
    raf = 0;
    if (!canvas || document.hidden) return;
    if (selected !== null && motion.angle && (now - motion.started) / 1000 > 2.5) {
      motion.base = rotationAt(now);
      motion.started = now;
      motion.axis = [0, 1, 0];
      motion.angle = 0;
      motion.idleSpeed = 0;
    }
    const interval = dragging ? 1000 / 60 : 1000 / 30;
    if (now - lastPaint >= interval - 1) {
      paint(now);
      lastPaint = now;
    }
    if (needsFrames(now)) ensureLoop();
  }

  function repaint(): void {
    const now = performance.now();
    paint(now);
    lastPaint = now;
    ensureLoop();
  }

  function paint(now: number): void {
    const el = canvas;
    const g = el?.getContext("2d");
    if (!el || !g || !width || !height) return;
    const current = items;
    const size = symbolSize();
    lastSymbolSize = size;
    if (pointsFor !== current.length) {
      points = fibonacciPoints(current.length);
      pointsFor = current.length;
    }
    const list = placements(points, rotationAt(now), width, height, size);
    lastPlacements = list;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    if (!current.length) {
      g.fillStyle = "rgba(236, 236, 241, 0.6)";
      g.font = "500 14px system-ui, -apple-system, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("Nothing here yet.", width / 2, height / 2);
      return;
    }
    const selectedAt = selected ? current.findIndex((item) => item.id === selected) : -1;
    for (const placement of list) {
      const item = current[placement.index];
      if (item) drawItem(g, item, placement, size, placement.index === selectedAt);
    }
  }

  function drawItem(
    g: CanvasRenderingContext2D,
    item: SphereItem,
    placement: SpherePlacement,
    size: number,
    isSelected: boolean,
  ): void {
    const opacity = 0.2 + (0.8 * (placement.depth + 1)) / 2;
    const radius = size / 2;
    g.save();
    g.globalAlpha = opacity;
    g.translate(placement.x, placement.y);
    g.scale(placement.scale, placement.scale);

    g.beginPath();
    g.arc(0, 0, radius, 0, Math.PI * 2);
    g.fillStyle = "#14151c";
    g.fill();
    g.fillStyle = item.tint;
    g.fill();

    if (item.coverUrl) {
      const entry = imageFor(item.coverUrl);
      if (entry.ready) {
        g.save();
        g.beginPath();
        g.arc(0, 0, radius, 0, Math.PI * 2);
        g.clip();
        g.drawImage(entry.img, -radius, -radius, size, size);
        g.restore();
      } else {
        drawInitials(g, item, size);
      }
    } else {
      drawInitials(g, item, size);
    }

    g.beginPath();
    g.arc(0, 0, radius, 0, Math.PI * 2);
    g.strokeStyle = isSelected ? item.color : item.stroke;
    g.lineWidth = isSelected ? 2 : 1;
    g.stroke();
    if (isSelected) {
      g.beginPath();
      g.arc(0, 0, radius + 5, 0, Math.PI * 2);
      g.strokeStyle = item.color;
      g.lineWidth = 2.5;
      g.stroke();
    }
    g.restore();
  }

  function drawInitials(g: CanvasRenderingContext2D, item: SphereItem, size: number): void {
    g.fillStyle = item.color;
    g.font = `650 ${Math.max(10, Math.round(size * 0.38))}px system-ui, -apple-system, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(initialsOf(item.title), 0, 0.5);
  }

  function resetForVariant(): void {
    selected = null;
    liveTitle = "";
    motion.base = identity();
    motion.started = performance.now();
    motion.axis = [0, 1, 0];
    motion.angle = 0;
    motion.idleSpeed = reduceMotion ? 0 : SPHERE_SPEED;
    pointsFor = -1;
    lastPlacements = [];
    repaint();
  }

  $effect(() => {
    void variant;
    untrack(() => resetForVariant());
  });

  $effect(() => {
    const el = canvas;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = rect.width;
      height = rect.height;
      const backingW = Math.max(1, Math.round(width * dpr));
      const backingH = Math.max(1, Math.round(height * dpr));
      if (el.width !== backingW) el.width = backingW;
      if (el.height !== backingH) el.height = backingH;
      paint(performance.now());
    };
    const observer = new ResizeObserver(() => untrack(measure));
    observer.observe(el);
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    reduceMotion = media.matches;
    const onMotion = () => {
      reduceMotion = media.matches;
      untrack(() => { restart(); repaint(); });
    };
    const onVisibility = () => { if (!document.hidden) repaint(); };
    media.addEventListener("change", onMotion);
    document.addEventListener("visibilitychange", onVisibility);
    untrack(() => {
      measure();
      resetForVariant();
    });
    return () => {
      observer.disconnect();
      media.removeEventListener("change", onMotion);
      document.removeEventListener("visibilitychange", onVisibility);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      images.clear();
    };
  });

  function cycle(step: number): void {
    variantIndex = (variantIndex + step + VARIANTS.length) % VARIANTS.length;
  }

  const pointer = {
    active: false,
    id: 0,
    downX: 0,
    downY: 0,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    vx: 0,
    vy: 0,
    moved: false,
  };

  function pointerDown(event: PointerEvent): void {
    if (!canvas || event.button !== 0) return;
    dragging = true;
    selected = null;
    liveTitle = "";
    restart(0);
    const rect = canvas.getBoundingClientRect();
    pointer.active = true;
    pointer.id = event.pointerId;
    pointer.downX = pointer.lastX = event.clientX - rect.left;
    pointer.downY = pointer.lastY = event.clientY - rect.top;
    pointer.lastTime = performance.now();
    pointer.vx = 0;
    pointer.vy = 0;
    pointer.moved = false;
    canvas.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    ensureLoop();
  }

  function pointerMove(event: PointerEvent): void {
    if (!pointer.active || event.pointerId !== pointer.id || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const dx = x - pointer.lastX;
    const dy = y - pointer.lastY;
    const now = performance.now();
    const dt = Math.max(0.001, (now - pointer.lastTime) / 1000);
    if (Math.hypot(x - pointer.downX, y - pointer.downY) > 4) pointer.moved = true;
    if (pointer.moved && (dx || dy)) {
      pointer.vx = dx / dt;
      pointer.vy = dy / dt;
      const radius = sphereRadius(width, height, lastSymbolSize);
      motion.base = normalize(multiply(dragRotation(dx, dy, radius), motion.base));
      motion.started = now;
      motion.angle = 0;
      motion.idleSpeed = 0;
      paint(now);
      lastPaint = now;
    }
    pointer.lastX = x;
    pointer.lastY = y;
    pointer.lastTime = now;
  }

  function pointerUp(event: PointerEvent): void {
    if (!pointer.active || event.pointerId !== pointer.id) return;
    pointer.active = false;
    dragging = false;
    if (!pointer.moved) {
      tapAt(pointer.lastX, pointer.lastY);
      return;
    }
    const axis = axisForTranslation(pointer.vx, pointer.vy);
    const angle = reduceMotion ? 0 : coastAngle(pointer.vx, pointer.vy, sphereRadius(width, height, lastSymbolSize));
    restart(idleSpeedFor());
    if (axis && angle > 0.0001) {
      motion.axis = axis;
      motion.angle = angle;
      motion.started = performance.now();
    }
    repaint();
  }

  function pointerCancel(event: PointerEvent): void {
    if (!pointer.active || event.pointerId !== pointer.id) return;
    pointer.active = false;
    dragging = false;
    restart(idleSpeedFor());
    repaint();
  }

  function tapAt(x: number, y: number): void {
    const index = hit(x, y, lastPlacements, lastSymbolSize);
    const current = items;
    if (index === null || !current[index]) {
      selected = null;
      liveTitle = "";
      restart(idleSpeedFor());
      repaint();
      return;
    }
    const item = current[index]!;
    selected = item.id;
    liveTitle = item.title;
    centerIndex(index);
  }

  function centerIndex(index: number): void {
    const now = performance.now();
    const point = points[index] ?? ([0, 0, 1] as Vec3);
    const turn = centering(point);
    restart(0);
    if (reduceMotion) {
      motion.base = normalize(multiply(fromAxisAngle(turn.axis, turn.angle), motion.base));
    } else if (turn.angle > 0.0001) {
      motion.axis = turn.axis;
      motion.angle = turn.angle;
      motion.started = now;
    }
    repaint();
  }
</script>

<div class="sphere-page">
  <div class="sphere-top">
    <button type="button" class="sphere-back" aria-label="Back to settings" title="Back to settings" onclick={onback}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m11 18-6-6 6-6"/></svg>
    </button>
    <div class="sphere-switch" role="group" aria-label="Sphere variant">
      <button type="button" aria-label="Previous variant" title="Previous variant" onclick={() => cycle(-1)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <span class="sphere-label" aria-live="polite">{variantLabel}</span>
      <button type="button" aria-label="Next variant" title="Next variant" onclick={() => cycle(1)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>
      </button>
    </div>
    <span></span>
  </div>

  <div class="sphere-stage" role="img" aria-label={`${variantLabel} sphere, ${items.length} items`}>
    <canvas
      bind:this={canvas}
      aria-hidden="true"
      onpointerdown={pointerDown}
      onpointermove={pointerMove}
      onpointerup={pointerUp}
      onpointercancel={pointerCancel}
      onlostpointercapture={pointerCancel}
    ></canvas>
  </div>
  <p class="sphere-hint hint">{items.length ? "Drag to spin. Tap a circle to bring it forward." : `No ${variantLabel.toLowerCase()} in your library yet.`}</p>
  <p class="sr-only" aria-live="polite">{liveTitle ? `Selected ${liveTitle}` : ""}</p>
</div>

<style>
  .sphere-page { display: flex; flex-direction: column; gap: 10px; padding: 0 0 14px; }
  .sphere-top { display: grid; grid-template-columns: 40px minmax(0, 1fr) 40px; align-items: center; gap: 8px; }
  .sphere-back {
    width: 40px; height: 40px; min-width: 40px; min-height: 40px; padding: 0;
    display: grid; place-items: center; border-radius: 50%;
    border: 1px solid var(--line); background: var(--panel); color: var(--text);
  }
  .sphere-back:hover { background: var(--panel2); }
  .sphere-switch {
    justify-self: center; display: inline-flex; align-items: center; gap: 2px;
    padding: 4px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel);
  }
  .sphere-switch button {
    width: 34px; height: 34px; min-width: 34px; min-height: 34px; padding: 0;
    display: grid; place-items: center; border: 0; border-radius: 50%;
    background: transparent; color: var(--text);
  }
  .sphere-switch button:hover { color: var(--accent); }
  .sphere-label { min-width: 88px; text-align: center; font-size: 13px; font-weight: 650; letter-spacing: .01em; }
  .sphere-stage {
    width: min(100%, 520px); aspect-ratio: 1; margin: 0 auto;
    border-radius: 24px; border: 1px solid var(--line); overflow: hidden; position: relative;
    background: radial-gradient(circle at 50% 42%, color-mix(in srgb, var(--accent) 16%, var(--panel)), var(--bg) 70%);
  }
  .sphere-stage canvas { display: block; width: 100%; height: 100%; touch-action: none; cursor: grab; }
  .sphere-stage canvas:active { cursor: grabbing; }
  .sphere-hint { text-align: center; margin: 0; }
  .sr-only {
    position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
    overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0;
  }
</style>
