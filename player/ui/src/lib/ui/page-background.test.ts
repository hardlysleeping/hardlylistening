import { expect, it, vi } from "vitest";
import { cacheArtworkBands, sampleArtworkBands } from "./page-background";

it("samples top, middle, and bottom, weighting color and ignoring transparent pixels", () => {
  const pixels = new Uint8ClampedArray([
    255, 0, 0, 255, 120, 120, 120, 255,
    255, 0, 255, 0, 0, 255, 0, 128,
    0, 0, 255, 255, 0, 0, 0, 0,
  ]);
  const bands = sampleArtworkBands(pixels, 2, 3);
  expect(bands?.[0]?.[0]).toBeGreaterThan(220);
  expect(bands?.[1]).toEqual([0, 255, 0]);
  expect(bands?.[2]).toEqual([0, 0, 255]);
});

it("shares a pending artwork read and remembers an unavailable cover", async () => {
  const read = vi.fn(async () => null);
  const sample = cacheArtworkBands(read);
  const first = sample("missing-cover");
  expect(sample("missing-cover")).toBe(first);
  await first;
  await sample("missing-cover");
  expect(read).toHaveBeenCalledTimes(1);
});
