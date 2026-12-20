export const CUE_KEYS = ["A", "B", "C", "D"] as const;
export const CUE_HOLD_MS = 550;
export type CueSlots = (number | null)[];

export function readCues(key: string): CueSlots {
  let saved: unknown;
  try { saved = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { /* storage unavailable */ }
  return CUE_KEYS.map((_, slot) => {
    const value = Array.isArray(saved) ? saved[slot] : null;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  });
}

export function writeCues(key: string, slots: CueSlots): void {
  try { localStorage.setItem(key, JSON.stringify(slots)); } catch { /* session only */ }
}
