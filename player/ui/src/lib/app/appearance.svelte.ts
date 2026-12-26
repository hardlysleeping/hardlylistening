/* Appearance, remembered on this device.
 *
 * The host paints from custom properties (`--accent`, `--bg`, `--panel` …), so a colour choice is
 * one property on `<html>` — no second stylesheet and nothing for a component to know about. The
 * choice belongs to the device, not the account: a phone and a desktop may want different
 * accents, and signing out must not repaint the login screen.
 */

export type Accent = "mint" | "violet" | "amber" | "rose" | "ice" | "custom";
export type Density = "roomy" | "cozy";
export type Theme = "system" | "light" | "dark" | "oled";
/** The halo behind the page and compact bar: one accent colour, artwork-sampled colours, or off. */
export type Glow = "accent" | "art" | "off";
/** Where the compact player docks: bottom is the original floating bar; left/right are vertical. */
export type PlayerPosition = "bottom" | "top" | "left" | "right";

export const ACCENTS: { id: Accent; name: string; value: string; ink: string }[] = [
  { id: "mint", name: "Mint", value: "#3ddc97", ink: "#08110d" },
  { id: "violet", name: "Violet", value: "#9b8cff", ink: "#0b0813" },
  { id: "amber", name: "Amber", value: "#ffc35c", ink: "#161004" },
  { id: "rose", name: "Rose", value: "#ff6f91", ink: "#17070c" },
  { id: "ice", name: "Ice", value: "#5ec8ff", ink: "#04121b" },
];

const KEY = "hl.player.appearance.v1";

interface Stored {
  accent: Accent;
  customAccent: string;
  density: Density;
  coverRadius: number;
  theme: Theme;
  glass: boolean;
  artMotion: boolean;
  artBackground: boolean;
  glow: Glow;
  playerPosition: PlayerPosition;
}

function load(): Stored {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Stored> | null;
    return {
      accent: [...ACCENTS.map((entry) => entry.id), "custom"].includes(raw?.accent as Accent) ? (raw!.accent as Accent) : "mint",
      customAccent: typeof raw?.customAccent === "string" && /^#[\da-f]{6}$/i.test(raw.customAccent) ? raw.customAccent : "#3ddc97",
      density: raw?.density === "cozy" ? "cozy" : "roomy",
      coverRadius: typeof raw?.coverRadius === "number" ? Math.min(Math.max(raw.coverRadius, 0), 22) : 12,
      theme: (["system", "light", "dark", "oled"] as const).includes(raw?.theme as Theme) ? (raw!.theme as Theme) : "system",
      glass: raw?.glass !== false,
      artMotion: raw?.artMotion !== false,
      artBackground: raw?.artBackground !== false,
      glow: (["accent", "art", "off"] as const).includes(raw?.glow as Glow) ? (raw!.glow as Glow) : "art",
      playerPosition: (["bottom", "top", "left", "right"] as const).includes(raw?.playerPosition as PlayerPosition)
        ? (raw!.playerPosition as PlayerPosition) : "bottom",
    };
  } catch {
    return { accent: "mint", customAccent: "#3ddc97", density: "roomy", coverRadius: 12, theme: "system", glass: true, artMotion: true, artBackground: true, glow: "art", playerPosition: "bottom" };
  }
}

export class Appearance {
  accent = $state<Accent>("mint");
  customAccent = $state("#3ddc97");
  density = $state<Density>("roomy");
  coverRadius = $state(12);
  theme = $state<Theme>("system");
  glass = $state(true);
  /** Art behind the page: the open album's or artist's cover, washed out — off means flat glass. */
  artBackground = $state(true);
  /** Slow, compositor-only drift of the blurred album artwork behind an open collection. */
  artMotion = $state(true);
  /** The page/bar halo: sampled artwork colours, a single accent tone, or none. */
  glow = $state<Glow>("art");
  /** Where the compact player sits; side positions use a vertical bar and clear the library. */
  playerPosition = $state<PlayerPosition>("bottom");

  constructor() {
    const stored = load();
    this.accent = stored.accent;
    this.customAccent = stored.customAccent;
    this.density = stored.density;
    this.coverRadius = stored.coverRadius;
    this.theme = stored.theme;
    this.glass = stored.glass;
    this.artBackground = stored.artBackground;
    this.artMotion = stored.artMotion;
    this.glow = stored.glow;
    this.playerPosition = stored.playerPosition;
  }

  get accentValue(): string {
    return this.accent === "custom" ? this.customAccent : ACCENTS.find((entry) => entry.id === this.accent)?.value ?? "#3ddc97";
  }

  get accentInk(): string {
    if (this.accent !== "custom") return ACCENTS.find((entry) => entry.id === this.accent)?.ink ?? "#08110d";
    const hex = this.customAccent.slice(1);
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#08110d" : "#ffffff";
  }

  /** Paint the choice. Called on every change and once on mount. */
  apply(): void {
    const root = document.documentElement;
    root.style.setProperty("--accent", this.accentValue);
    root.style.setProperty("--accent-ink", this.accentInk);
    root.style.setProperty("--card-radius", `${this.coverRadius}px`);
    root.dataset.density = this.density;
    root.dataset.theme = this.theme === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : this.theme;
    root.dataset.glass = this.glass ? "on" : "off";
    root.dataset.bgart = this.artBackground ? "on" : "off";
    root.dataset.artmotion = this.artMotion ? "on" : "off";
    root.dataset.glow = this.glow;
    root.dataset.playerpos = this.playerPosition;
  }

  save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify({ accent: this.accent, customAccent: this.customAccent, density: this.density, coverRadius: this.coverRadius, theme: this.theme, glass: this.glass, artBackground: this.artBackground, artMotion: this.artMotion, glow: this.glow, playerPosition: this.playerPosition }));
    } catch {
      /* a full or private store is not a reason to fail a colour change */
    }
  }

  set(next: Partial<{ accent: Accent; customAccent: string; density: Density; coverRadius: number; theme: Theme; glass: boolean; artBackground: boolean; artMotion: boolean; glow: Glow; playerPosition: PlayerPosition }>): void {
    if (next.accent) this.accent = next.accent;
    if (typeof next.customAccent === "string" && /^#[\da-f]{6}$/i.test(next.customAccent)) this.customAccent = next.customAccent;
    if (next.density) this.density = next.density;
    if (typeof next.coverRadius === "number") this.coverRadius = next.coverRadius;
    if (next.theme) this.theme = next.theme;
    if (typeof next.glass === "boolean") this.glass = next.glass;
    if (typeof next.artBackground === "boolean") this.artBackground = next.artBackground;
    if (typeof next.artMotion === "boolean") this.artMotion = next.artMotion;
    if (next.glow) this.glow = next.glow;
    if (next.playerPosition) this.playerPosition = next.playerPosition;
    this.apply();
    this.save();
  }
}
