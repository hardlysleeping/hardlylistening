import { expect, it } from "vitest";
import { glitchAmount } from "./glitch";
import type { TrackAnalysis } from "./envelope";

function analysis(level: number, bass: number, treble: number): TrackAnalysis {
  return {
    envelope: new Float32Array([level, level]),
    bass: new Float32Array([bass, bass]),
    treble: new Float32Array([treble, treble]),
  };
}

it("rises with louder, heavier and brighter passages", () => {
  expect(glitchAmount(null, 0.5)).toBe(0);
  const quiet = glitchAmount(analysis(0.1, 0.1, 0.1), 0.5);
  const loud = glitchAmount(analysis(0.9, 0.1, 0.1), 0.5);
  const heavy = glitchAmount(analysis(0.1, 1, 0.1), 0.5);
  const bright = glitchAmount(analysis(0.1, 0.1, 1), 0.5);
  expect(loud).toBeGreaterThan(quiet);
  expect(heavy).toBeGreaterThan(quiet);
  expect(bright).toBeGreaterThan(quiet);
  expect(glitchAmount(analysis(1, 1, 1), 0.5)).toBe(1);
});
