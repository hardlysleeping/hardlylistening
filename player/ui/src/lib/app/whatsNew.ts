/** Release notes for the What's New sheet. Add an entry for every version bump; the sheet
 *  compares the running version to the last seen one numerically, so an older seen build
 *  never suppresses a newer note. */
export const WHATS_NEW_KEY = "hl.player.whatsNewSeen";

export interface ReleaseNote {
  version: string;
  title: string;
  items: string[];
}

export const RELEASES: ReleaseNote[] = [
  {
    version: "0.7.11",
    title: "What's new",
    items: [
      "The bottom bar now returns when a search or a trip back from a member profile takes you to the top of the page.",
    ],
  },
  {
    version: "0.7.10",
    title: "What's new",
    items: [
      "The original full-width bottom bar is back, with the compact player's half-pill shape; it slides away while scrolling down and returns when scrolling up.",
      "Search is back at the top of the library header.",
      "The fullscreen player opens and closes with a slide and fade instead of the squashing effect.",
      "On this device now shares the same header styling as the other library pages.",
      "Fixed the compact progress light and background edges so everything follows the rounded player corners.",
    ],
  },
  {
    version: "0.7.9",
    title: "What's new",
    items: [
      "A 3D sphere of your artists, albums and songs, from Settings → Experimental.",
      "Music-reactive chromatic glitch on the playing artwork, stronger on louder, heavier and brighter passages.",
      "Optional accent colour taken from the playing album art, on both the phone app and the site.",
      "New cover walls: bento mosaic, offset honeycomb, justified rows and masonry — the original honeycomb stays.",
      "The bottom menu slips into a glass button beside the compact player while you scroll, then slides back.",
      "Playing rows show animated now-playing bars instead of the duration.",
      "Less battery: paused ambient backgrounds and shaders now stop instead of animating.",
      "Experimental Topographic Lines background option.",
    ],
  },
];

export function numericVersion(value: string): number[] {
  return String(value || "0").split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
}

export function versionNewer(current: string, seen: string | null): boolean {
  if (!seen) return true;
  const a = numericVersion(current);
  const b = numericVersion(seen);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

export function releaseFor(version: string): ReleaseNote {
  return RELEASES.find((release) => release.version === version) ?? {
    version,
    title: "What's new",
    items: ["Bug fixes and improvements."],
  };
}
