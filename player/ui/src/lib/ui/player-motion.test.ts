import { expect, it } from "vitest";
import { commitsCompactPull, settleDuration } from "./player-transition";

it("distinguishes a short flick from a reversal and a deliberate pull", () => {
  expect(commitsCompactPull(29, 0.9, 30)).toBe(true);
  expect(commitsCompactPull(75, -0.7, 110)).toBe(false);
  expect(commitsCompactPull(75, 0, 75)).toBe(true);
});

it("settles faster for a release moving toward the target", () => {
  expect(settleDuration(0.35, 1, 1)).toBeLessThan(settleDuration(0.35, 1, -1));
  expect(settleDuration(0.03, 0, 0)).toBeLessThan(settleDuration(0.7, 0, 0));
});
