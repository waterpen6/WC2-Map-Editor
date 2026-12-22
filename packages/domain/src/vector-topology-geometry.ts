import type { Point, Rect } from "./types";

export const DEFAULT_TOPOLOGY_TOLERANCE = 1e-4;

export interface CanonicalPointAccumulator {
  x: number;
  y: number;
  count: number;
}

export function normalizePolyline(points: readonly Point[], closed: boolean, tolerance: number): Point[] {
  const normalized: Point[] = [];
  for (const point of points) {
    const previous = normalized.at(-1);
    if (previous && pointsNear(previous, point, tolerance)) continue;
    normalized.push({ ...point });
  }
  if (closed && normalized.length > 1 && pointsNear(normalized[0]!, normalized.at(-1)!, tolerance)) {
    normalized.pop();
  }
  return normalized;
}

export function removeClosingPoint(points: readonly Point[], tolerance: number): Point[] {
  const result = points.map((point) => ({ ...point }));
  if (result.length > 1 && pointsNear(result[0]!, result.at(-1)!, tolerance)) result.pop();
  return result;
}

export function registerCanonicalPoint(
  accumulators: Map<string, CanonicalPointAccumulator>,
  point: Point,
  tolerance: number
): void {
  const key = topologyPointKey(point, tolerance);
  const current = accumulators.get(key);
  if (current) {
    current.x += point.x;
    current.y += point.y;
    current.count += 1;
  } else {
    accumulators.set(key, { x: point.x, y: point.y, count: 1 });
  }
}

export function resolveCanonicalPoints(
  accumulators: ReadonlyMap<string, CanonicalPointAccumulator>
): Map<string, Point> {
  return new Map([...accumulators].map(([key, value]) => [key, {
    x: value.x / value.count,
    y: value.y / value.count
  }]));
}

export function addIndex(target: Map<string, number[]>, key: string, index: number): void {
  const entries = target.get(key) ?? [];
  entries.push(index);
  target.set(key, entries);
}

export function topologyPointKey(point: Point, tolerance: number): string {
  return `${Math.round(point.x / tolerance)}:${Math.round(point.y / tolerance)}`;
}

export function pointsNear(left: Point, right: Point, tolerance: number): boolean {
  return Math.hypot(left.x - right.x, left.y - right.y) <= tolerance;
}

export function pointsBounds(points: readonly Point[]): Rect {
  let minX = points[0]?.x ?? 0;
  let minY = points[0]?.y ?? 0;
  let maxX = minX;
  let maxY = minY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
