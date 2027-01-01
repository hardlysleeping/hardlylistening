/* Geometry for the experimental 3D sphere: a Fibonacci lattice on a unit sphere, projected
 * with perspective and turned by a quaternion. The maths is the SwiftUI Blocks Icon Cloud
 * Sphere reference (`cameraDistance = 3`, same projection and hit reach), written without simd. */

export type Vec3 = [number, number, number];
/** x, y, z, w */
export type Quat = [number, number, number, number];

export const CAMERA_DISTANCE = 3;
export const SPHERE_RATE = 4;
export const SPHERE_SPEED = 0.25;

export interface SpherePlacement {
  index: number;
  x: number;
  y: number;
  /** 1 in front, 0.5 at the back. */
  scale: number;
  /** +1 front, -1 back. */
  depth: number;
}

export function identity(): Quat {
  return [0, 0, 0, 1];
}

export function normalize(q: Quat): Quat {
  const length = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!length) return identity();
  return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
}

export function multiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function fromAxisAngle(axis: Vec3, angle: number): Quat {
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  if (!length || !angle) return identity();
  const half = angle / 2;
  const s = Math.sin(half) / length;
  return normalize([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)]);
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  // v' = q * (0, v) * conj(q)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/** `count` points spread evenly over the unit sphere (Fibonacci lattice). */
export function fibonacciPoints(count: number): Vec3[] {
  if (count <= 0) return [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const points: Vec3[] = [];
  for (let index = 0; index < count; index += 1) {
    const y = 1 - (2 * (index + 0.5)) / count;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const angle = golden * index;
    points.push([Math.cos(angle) * ring, y, Math.sin(angle) * ring]);
  }
  return points;
}

/** Radius of the sphere in a view, leaving room for a symbol on its edge. */
export function sphereRadius(width: number, height: number, symbolSize: number): number {
  return Math.max(Math.min(width, height) - symbolSize, 0) / 2;
}

/** Perspective projection to a disc of radius 1; y points down on screen. */
export function project(point: Vec3): { x: number; y: number; scale: number } {
  const d = CAMERA_DISTANCE;
  const perspective = d / (d - point[2]);
  const extent = d / Math.sqrt(d * d - 1);
  return {
    x: (point[0] * perspective) / extent,
    y: (-point[1] * perspective) / extent,
    scale: (d - 1) / (d - point[2]),
  };
}

export function placements(
  points: readonly Vec3[],
  rotation: Quat,
  width: number,
  height: number,
  symbolSize: number,
): SpherePlacement[] {
  const radius = sphereRadius(width, height, symbolSize);
  const out: SpherePlacement[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const turned = rotate(rotation, points[index]!);
    const p = project(turned);
    out.push({
      index,
      x: width / 2 + p.x * radius,
      y: height / 2 + p.y * radius,
      scale: p.scale,
      depth: turned[2],
    });
  }
  out.sort((a, b) => a.depth - b.depth);
  return out;
}

/** Front-most symbol on the near half under the point, with at least a 44 px target. */
export function hit(
  x: number,
  y: number,
  list: readonly SpherePlacement[],
  symbolSize: number,
): number | null {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const p = list[i]!;
    if (p.depth <= 0) continue;
    const reach = Math.max(symbolSize * p.scale, 44) / 2;
    if (Math.hypot(x - p.x, y - p.y) <= reach) return p.index;
  }
  return null;
}

export function axisForTranslation(dx: number, dy: number): Vec3 | null {
  const length = Math.hypot(dx, dy);
  if (!length || !Number.isFinite(length)) return null;
  return [dy / length, dx / length, 0];
}

function pointsPerRadian(radius: number): number {
  const d = CAMERA_DISTANCE;
  return radius * Math.sqrt((d + 1) / (d - 1));
}

export function dragRotation(dx: number, dy: number, radius: number): Quat {
  const scale = pointsPerRadian(radius);
  const axis = scale > 0 ? axisForTranslation(dx, dy) : null;
  if (!scale || !axis) return identity();
  return fromAxisAngle(axis, Math.hypot(dx, dy) / scale);
}

/** How far a flick coasts, up to one whole turn. */
export function coastAngle(vx: number, vy: number, radius: number): number {
  const scale = pointsPerRadian(radius);
  if (!scale) return 0;
  return Math.min(Math.hypot(vx, vy) / scale / SPHERE_RATE, 2 * Math.PI);
}

/** The shortest turn bringing a point on the unit sphere to the front (+z). */
export function centering(point: Vec3): { axis: Vec3; angle: number } {
  const length = Math.hypot(point[0], point[1], point[2]) || 1;
  const p: Vec3 = [point[0] / length, point[1] / length, point[2] / length];
  if (p[2] < -0.999999) return { axis: [0, 1, 0], angle: Math.PI };
  // from p to (0, 0, 1): axis = p x front, angle = acos(p . front)
  const axis: Vec3 = [p[1], -p[0], 0];
  const axisLength = Math.hypot(axis[0], axis[1], axis[2]);
  const angle = Math.acos(Math.max(-1, Math.min(1, p[2])));
  if (axisLength < 0.000001 || angle < 0.000001) return { axis: [0, 1, 0], angle: 0 };
  return { axis: [axis[0] / axisLength, axis[1] / axisLength, 0], angle };
}
