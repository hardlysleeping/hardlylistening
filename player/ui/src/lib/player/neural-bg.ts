/* The plasma player background controller is the site's own classic script
   (`web/js/player-bg.js`), bundled here so both surfaces share one shader, one palette
   sampler and one pause/resize policy. This module only gives the window global a type. */

export interface PlayerBgOptions {
  url?: string;
  title?: string;
  image?: HTMLImageElement;
  active?: boolean;
  animate?: boolean;
  dither?: boolean;
  ditherType?: number;
  ditherLevels?: number;
}

export interface PlayerBgController {
  update(options?: PlayerBgOptions): void;
  setArt(url?: string, title?: string, image?: HTMLImageElement): void;
  setActive(active?: boolean): void;
  destroy(): void;
}

export interface PlayerPalette {
  base: [number, number, number];
  mid: [number, number, number];
  accent: [number, number, number];
}

export interface PlayerBgApi {
  apply(canvas: HTMLCanvasElement, options?: PlayerBgOptions): PlayerBgController | null;
  release(canvas: HTMLCanvasElement): void;
  paletteFor?(url: string, title: string, image?: HTMLImageElement): Promise<PlayerPalette | null>;
  /** Like `paletteFor` but null when the cover could not be sampled (never a title fallback). */
  artworkPalette?(url: string, image?: HTMLImageElement | null): Promise<PlayerPalette | null>;
  fallbackPalette?(title: string): PlayerPalette;
  setArt?: (url: string, title: string, image?: HTMLImageElement) => void;
}

declare global {
  interface Window {
    PlayerBg?: PlayerBgApi;
  }
}

export function playerBg(): PlayerBgApi | undefined {
  return typeof window === "undefined" ? undefined : window.PlayerBg;
}
