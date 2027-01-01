/* Ordered Bayer dithering to a small palette. Default is 2-bit per channel (4 levels = 64
 * colours) with a Bayer 4×4 matrix; other matrix sizes, noise and pure threshold are offered
 * too. Pure pixel maths so it runs once per artwork and can be unit tested. */
import type { DitherPalette, DitherType } from "./ditherSettings.svelte";

const MATRICES: Record<string, number[][]> = {};
function bayerMatrix(order: number): number[][] {
  const key = String(order);
  if (MATRICES[key]) return MATRICES[key]!;
  if (order <= 1) { MATRICES[key] = [[0]]; return MATRICES[key]!; }
  const half = bayerMatrix(order / 2);
  const size = order;
  const out = Array.from({ length: size }, () => Array<number>(size).fill(0));
  for (let y = 0; y < size / 2; y += 1) {
    for (let x = 0; x < size / 2; x += 1) {
      const v = half[y]![x]! * 4;
      out[y]![x] = v;
      out[y]![x + size / 2] = v + 2;
      out[y + size / 2]![x] = v + 3;
      out[y + size / 2]![x + size / 2] = v + 1;
    }
  }
  MATRICES[key] = out;
  return out;
}

function thresholdAt(type: DitherType, x: number, y: number): number {
  if (type === "threshold") return 0.5;
  if (type === "noise") {
    const value = Math.sin(x * 12.9898 + y * 78.233 + 4.1414) * 43758.5453;
    return value - Math.floor(value);
  }
  const order = type === "bayer2" ? 2 : type === "bayer8" ? 8 : 4;
  const matrix = bayerMatrix(order);
  return (matrix[y % order]![x % order]! + 0.5) / (order * order);
}

export function paletteLevels(palette: DitherPalette): number {
  return palette === "1bit" ? 2 : palette === "3bit" ? 8 : palette === "4bit" ? 16 : 4;
}

/** Mutates a copy of the pixels into the dithered palette. */
export function ditherPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  type: DitherType,
  palette: DitherPalette,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels);
  const levels = paletteLevels(palette);
  const steps = levels - 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const t = thresholdAt(type, x, y);
      if (palette === "1bit") {
        const lum = (out[index]! * 0.299 + out[index + 1]! * 0.587 + out[index + 2]! * 0.114) / 255;
        const v = lum + (t - 0.5) > 0.5 ? 255 : 0;
        out[index] = v; out[index + 1] = v; out[index + 2] = v;
      } else {
        for (let c = 0; c < 3; c += 1) {
          const value = out[index + c]! / 255;
          const q = Math.max(0, Math.min(steps, Math.floor(value * steps + t)));
          out[index + c] = Math.round((q / steps) * 255);
        }
      }
    }
  }
  return out;
}

interface CachedImage { img: HTMLImageElement; ready: boolean; pending: boolean }
const images = new Map<string, CachedImage>();
function imageFor(url: string): CachedImage {
  let entry = images.get(url);
  if (!entry) {
    entry = { img: new Image(), ready: false, pending: false };
    images.set(url, entry);
  }
  if (!entry.ready && !entry.pending) {
    entry.pending = true;
    const target = entry;
    target.img.crossOrigin = "anonymous";
    target.img.onload = () => { target.ready = true; target.pending = false; };
    target.img.onerror = () => { target.pending = false; };
    target.img.src = url;
  }
  return entry;
}

const cache = new Map<string, Promise<string | null>>();

/** A cached dithered PNG data URL for a cover; null when the image cannot be read. */
export function ditherImageUrl(
  url: string,
  type: DitherType,
  palette: DitherPalette,
): Promise<string | null> {
  if (!url) return Promise.resolve(null);
  const key = `${url}|${type}|${palette}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const pending = new Promise<string | null>((resolve) => {
    const load = () => {
      const entry = imageFor(url);
      if (entry.ready) { finish(entry.img); return; }
      if (!entry.pending) { resolve(null); return; }
      entry.img.addEventListener("load", () => finish(entry.img), { once: true });
      entry.img.addEventListener("error", () => resolve(null), { once: true });
    };
    const finish = (image: HTMLImageElement) => {
      try {
        if (image.naturalWidth <= 1 || image.naturalHeight <= 1) { resolve(null); return; }
        const scale = Math.min(1, 640 / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) { resolve(null); return; }
        context.drawImage(image, 0, 0, width, height);
        const data = context.getImageData(0, 0, width, height);
        data.data.set(ditherPixels(data.data, width, height, type, palette));
        context.putImageData(data, 0, 0);
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    load();
  });
  cache.set(key, pending);
  if (cache.size > 90) cache.delete(cache.keys().next().value!);
  return pending;
}

/** Draw a dithered colour field (used behind the CSS player backgrounds) from three CSS colours. */
export function paintDitheredField(
  canvas: HTMLCanvasElement,
  colors: [string, string, string],
  type: DitherType,
  palette: DitherPalette,
): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  if (!cssW || !cssH) return;
  const scale = 0.25;
  const w = Math.max(8, Math.round(cssW * scale));
  const h = Math.max(8, Math.round(cssH * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const gradient = context.createLinearGradient(0, 0, w, h);
  gradient.addColorStop(0, colors[0]);
  gradient.addColorStop(0.55, colors[1]);
  gradient.addColorStop(1, colors[2]);
  context.fillStyle = gradient;
  context.fillRect(0, 0, w, h);
  try {
    const data = context.getImageData(0, 0, w, h);
    data.data.set(ditherPixels(data.data, w, h, type, palette));
    context.putImageData(data, 0, 0);
  } catch { /* unreadable canvas keeps the smooth field */ }
}
