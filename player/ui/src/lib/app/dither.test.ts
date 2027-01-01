import { expect, it } from "vitest";
import { ditherPixels, paletteLevels } from "./dither";
import { versionNewer } from "./whatsNew";

it("defaults to 2-bit (64 colours via 4 levels per channel) and quantises with Bayer", () => {
  expect(paletteLevels("2bit")).toBe(4);
  const source = new Uint8ClampedArray([0, 0, 0, 255, 120, 120, 120, 255, 255, 200, 80, 255, 60, 180, 240, 255]);
  const out = ditherPixels(source, 4, 1, "bayer4", "2bit");
  const values = new Set<number>();
  for (let i = 0; i < out.length; i += 4) for (let c = 0; c < 3; c += 1) values.add(out[i + c]!);
  for (const value of values) {
    expect([0, 85, 170, 255]).toContain(value);
  }
  expect(out).not.toEqual(source);
});

it("compares versions numerically", () => {
  expect(versionNewer("0.7.10", "0.7.9")).toBe(true);
  expect(versionNewer("0.7.9", "0.7.9")).toBe(false);
  expect(versionNewer("0.7.9", "999.0.0")).toBe(false);
  expect(versionNewer("0.7.9", null)).toBe(true);
});
