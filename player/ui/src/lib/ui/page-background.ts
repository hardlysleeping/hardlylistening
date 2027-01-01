type RGB = [number, number, number];
type ArtworkBands = (RGB | null)[];

/** Canvas supplies straight RGB and separate alpha, including for any transparent padding. */
export function sampleArtworkBands(pixels: Uint8ClampedArray, width: number, height: number): ArtworkBands {
  if (width < 1 || height < 1 || pixels.length < width * height * 4) return [null, null, null];
  const bands = Array.from({ length: 3 }, () => ({ red: 0, green: 0, blue: 0, weight: 0 }));
  for (let row = 0; row < height; row++) {
    const band = bands[Math.floor(row * 3 / height)]!;
    for (let column = 0; column < width; column++) {
      const offset = (row * width + column) * 4;
      const red = pixels[offset]!, green = pixels[offset + 1]!, blue = pixels[offset + 2]!, alpha = pixels[offset + 3]!;
      const weight = (alpha / 255) * (0.15 + (Math.max(red, green, blue) - Math.min(red, green, blue)) / 255);
      band.red += red * weight;
      band.green += green * weight;
      band.blue += blue * weight;
      band.weight += weight;
    }
  }
  return bands.map(({ red, green, blue, weight }) => weight
    ? [Math.round(red / weight), Math.round(green / weight), Math.round(blue / weight)]
    : null);
}

export function cacheArtworkBands(read: (url: string) => Promise<ArtworkBands | null>) {
  const cache = new Map<string, Promise<ArtworkBands | null>>();
  return (url: string): Promise<ArtworkBands | null> => {
    const existing = cache.get(url);
    if (existing) return existing;
    const pending = read(url);
    cache.set(url, pending);
    if (cache.size > 80) cache.delete(cache.keys().next().value!);
    return pending;
  };
}

const SAMPLE_SIZE = 24;

export const artworkBands = cacheArtworkBands(async (url) => {
  try {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = url;
    await image.decode();
    if (image.naturalWidth <= 1 || image.naturalHeight <= 1) return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const { data } = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return sampleArtworkBands(data, SAMPLE_SIZE, SAMPLE_SIZE);
  } catch {
    // Missing art and covers the browser cannot sample both use the page's theme.
    return null;
  }
});

/** A low-resolution, viewport-only field. Even a large song wall never grows its workload. */
export function drawParticleField(canvas: HTMLCanvasElement, animate = true): () => void {
  const context = canvas.getContext("2d");
  if (!context) return () => {};
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const dots = Array.from({ length: 44 }, () => ({
    x: Math.random(), y: Math.random(),
    dx: (Math.random() - 0.5) * 0.012, dy: (Math.random() - 0.5) * 0.012,
  }));
  let width = 0, height = 0, timer: ReturnType<typeof setTimeout> | undefined;
  let previous = 0;

  const paint = (elapsed: number): void => {
    context.clearRect(0, 0, width, height);
    const points = dots.slice(0, Math.min(dots.length, Math.round(20 + width * height / 35000))).map((dot) => {
      dot.x = Math.max(0, Math.min(1, dot.x + dot.dx * elapsed));
      dot.y = Math.max(0, Math.min(1, dot.y + dot.dy * elapsed));
      if ((dot.x === 0 && dot.dx < 0) || (dot.x === 1 && dot.dx > 0)) dot.dx *= -1;
      if ((dot.y === 0 && dot.dy < 0) || (dot.y === 1 && dot.dy > 0)) dot.dy *= -1;
      return { x: dot.x * width, y: dot.y * height };
    });
    const links = new Path2D();
    const marks = new Path2D();
    for (const [index, point] of points.entries()) {
      marks.moveTo(point.x + 1.6, point.y);
      marks.arc(point.x, point.y, 1.6, 0, 2 * Math.PI);
      for (let other = index + 1; other < points.length; other++) {
        const neighbor = points[other]!;
        if ((point.x - neighbor.x) ** 2 + (point.y - neighbor.y) ** 2 >= 120 ** 2) continue;
        links.moveTo(point.x, point.y);
        links.lineTo(neighbor.x, neighbor.y);
      }
    }
    context.strokeStyle = "rgba(255,255,255,.15)";
    context.stroke(links);
    context.fillStyle = "rgba(255,255,255,.35)";
    context.fill(marks);
  };

  function frame(): void {
    const now = performance.now();
    paint(Math.min(0.08, (now - previous) / 1000));
    previous = now;
    timer = setTimeout(frame, 1000 / 24);
  }

  function sync(): void {
    clearTimeout(timer);
    if (document.hidden || !width || !height) return;
    paint(0);
    if (!motion.matches && animate) {
      previous = performance.now();
      timer = setTimeout(frame, 1000 / 24);
    }
  }

  const resize = new ResizeObserver(([entry]) => {
    if (!entry) return;
    ({ width, height } = entry.contentRect);
    const scale = Math.min(1, 960 / Math.max(1, width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    sync();
  });
  resize.observe(canvas);
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", sync);
  return () => {
    clearTimeout(timer);
    resize.disconnect();
    document.removeEventListener("visibilitychange", sync);
    motion.removeEventListener("change", sync);
  };
}
