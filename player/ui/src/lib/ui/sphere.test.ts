import { expect, it } from "vitest";
import {
  centering,
  dragRotation,
  fibonacciPoints,
  hit,
  identity,
  multiply,
  placements,
  rotate,
} from "./sphere";

it("spreads points evenly over the unit sphere", () => {
  const points = fibonacciPoints(30);
  expect(points).toHaveLength(30);
  for (const point of points) {
    expect(Math.hypot(...point)).toBeCloseTo(1, 6);
  }
});

it("a centering turn brings its point to the front", () => {
  const point = fibonacciPoints(24)[7]!;
  const turn = centering(point);
  const applied = multiply(
    [turn.axis[0] * Math.sin(turn.angle / 2), turn.axis[1] * Math.sin(turn.angle / 2), 0, Math.cos(turn.angle / 2)],
    identity(),
  );
  const turned = rotate(applied, point);
  expect(turned[2]).toBeCloseTo(1, 4);
});

it("places the front item larger and hit-tests only the near half", () => {
  const points = fibonacciPoints(12);
  const list = placements(points, identity(), 300, 300, 44);
  const front = list[list.length - 1]!;
  expect(front.depth).toBeGreaterThan(0);
  expect(front.scale).toBeGreaterThan(0.9);
  expect(hit(front.x, front.y, list, 44)).toBe(front.index);
  expect(hit(0, 0, list, 44)).toBeNull();
});

it("drags with the finger and makes no rotation for a still pointer", () => {
  expect(dragRotation(0, 0, 120)).toEqual(identity());
  expect(dragRotation(20, 0, 120)).not.toEqual(identity());
});
