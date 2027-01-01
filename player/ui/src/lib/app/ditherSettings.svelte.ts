/** Live dither choice, mirrored from Appearance.apply() so components that do not receive the
 *  Appearance instance (covers, player art, backgrounds) can react without prop threading. */
export type DitherType = "bayer2" | "bayer4" | "bayer8" | "noise" | "threshold";
export type DitherPalette = "1bit" | "2bit" | "3bit" | "4bit";

export const DITHER_TYPES: { id: DitherType; name: string }[] = [
  { id: "bayer4", name: "Bayer 4×4" },
  { id: "bayer8", name: "Bayer 8×8" },
  { id: "bayer2", name: "Bayer 2×2" },
  { id: "noise", name: "Noise" },
  { id: "threshold", name: "Threshold" },
];

export const DITHER_PALETTES: { id: DitherPalette; name: string }[] = [
  { id: "2bit", name: "2-bit · 64 colours" },
  { id: "1bit", name: "1-bit · mono" },
  { id: "3bit", name: "3-bit · 512 colours" },
  { id: "4bit", name: "4-bit · 4096 colours" },
];

export const ditherState = $state<{
  enabled: boolean;
  type: DitherType;
  palette: DitherPalette;
  playerArt: boolean;
  allArt: boolean;
}>({
  enabled: false,
  type: "bayer4",
  palette: "2bit",
  playerArt: true,
  allArt: false,
});

export function syncDitherState(next: {
  enabled: boolean; type: DitherType; palette: DitherPalette; playerArt: boolean; allArt: boolean;
}): void {
  ditherState.enabled = next.enabled;
  ditherState.type = next.type;
  ditherState.palette = next.palette;
  ditherState.playerArt = next.playerArt;
  ditherState.allArt = next.allArt;
}
