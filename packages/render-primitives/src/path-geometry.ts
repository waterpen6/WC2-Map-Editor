import type { Point, Rect } from "@wc2/domain";

export interface SegmentProjection {
  point: Point;
  distance: number;
  ratio: number;
}

export interface SegmentIntersection {
  point: Point;
  ratioA: number;
  ratioB: number;
}

export interface RingProjection extends SegmentProjection {
  position: number;
  segmentIndex: number;
}

export interface RingMetrics {
  points: Point[];
  cumulative: number[];
  total: number;
}

export function projectPointToSegment(point: Point, start: Point, end: Point): SegmentProjection {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const ratio = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared));
  const projected = { x: start.x + deltaX * ratio, y: start.y + deltaY * ratio };
  return {
    point: projected,
    distance: Math.hypot(point.x - projected.x, point.y - projected.y),
    ratio
  };
}

export function intersectSegments(
  startA: Point,
  endA: Point,
  startB: Point,
  endB: Point,
  epsilon = 1e-6
): SegmentIntersection | null {
  const aX = endA.x - startA.x;
  const aY = endA.y - startA.y;
  const bX = endB.x - startB.x;
  const bY = endB.y - startB.y;
  const denominator = cross(aX, aY, bX, bY);
  const offsetX = startB.x - startA.x;
  const offsetY = startB.y - startA.y;

  if (Math.abs(denominator) <= epsilon) {
    if (Math.abs(cross(offsetX, offsetY, aX, aY)) > epsilon) return null;
    const lengthSquared = aX * aX + aY * aY;
    if (lengthSquared <= epsilon * epsilon) return null;
    const startRatio = (offsetX * aX + offsetY * aY) / lengthSquared;
    const endRatio = startRatio + (bX * aX + bY * aY) / lengthSquared;
    const overlapStart = Math.max(0, Math.min(startRatio, endRatio));
    const overlapEnd = Math.min(1, Math.max(startRatio, endRatio));
    if (overlapEnd < overlapStart - epsilon) return null;
    const ratioA = Math.max(0, Math.min(1, overlapStart));
    const point = { x: startA.x + aX * ratioA, y: startA.y + aY * ratioA };
    const projection = projectPointToSegment(point, startB, endB);
    return { point, ratioA, ratioB: projection.ratio };
  }

  
  
  if (startA.x === startB.x && startA.y === startB.y) return {point: startA, ratioA: 0, ratioB: 0};
  if (startA.x === endB.x && startA.y === endB.y) return {point: startA, ratioA: 0, ratioB: 1};
  if (endA.x === startB.x && endA.y === startB.y) return {point: endA, ratioA: 1, ratioB: 0};
  if (endA.x === endB.x && endA.y === endB.y) return {point: endA, ratioA: 1, ratioB: 1};
  const ratioA = cross(offsetX, offsetY, bX, bY) / denominator;
  const ratioB = cross(offsetX, offsetY, aX, aY) / denominator;
  if (ratioA < -epsilon || ratioA > 1 + epsilon || ratioB < -epsilon || ratioB > 1 + epsilon) return null;
  const boundedA = Math.max(0, Math.min(1, ratioA));
  return {
    point: { x: startA.x + aX * boundedA, y: startA.y + aY * boundedA },
    ratioA: boundedA,
    ratioB: Math.max(0, Math.min(1, ratioB))
  };
}

export function createRingMetrics(points: readonly Point[]): RingMetrics {
  const ring = removeClosingDuplicate(points);
  const cumulative = [0];
  for (let index = 0; index < ring.length; index += 1) {
    const start = ring[index]!;
    const end = ring[(index + 1) % ring.length]!;
    cumulative.push(cumulative[index]! + Math.hypot(end.x - start.x, end.y - start.y));
  }
  return { points: ring, cumulative, total: cumulative.at(-1) ?? 0 };
}

export function projectToRing(metrics: RingMetrics, target: Point): RingProjection {
  let result: RingProjection = {
    point: { ...metrics.points[0]! },
    distance: Number.POSITIVE_INFINITY,
    ratio: 0,
    position: 0,
    segmentIndex: 0
  };
  for (let index = 0; index < metrics.points.length; index += 1) {
    const start = metrics.points[index]!;
    const end = metrics.points[(index + 1) % metrics.points.length]!;
    const projection = projectPointToSegment(target, start, end);
    if (projection.distance >= result.distance) continue;
    result = {
      ...projection,
      position: metrics.cumulative[index]! + Math.hypot(end.x - start.x, end.y - start.y) * projection.ratio,
      segmentIndex: index
    };
  }
  return result;
}

export function ringArc(metrics: RingMetrics, start: number, end: number): Point[] {
  if (metrics.total <= 0) return [];
  const normalizedStart = normalizeRingPosition(start, metrics.total);
  let normalizedEnd = normalizeRingPosition(end, metrics.total);
  if (normalizedEnd <= normalizedStart) normalizedEnd += metrics.total;
  const result = [pointAtRingPosition(metrics, normalizedStart)];
  for (let lap = 0; lap <= 1; lap += 1) {
    for (let index = 1; index < metrics.cumulative.length; index += 1) {
      const position = metrics.cumulative[index]! + lap * metrics.total;
      if (position <= normalizedStart + 1e-6 || position >= normalizedEnd - 1e-6) continue;
      result.push({ ...metrics.points[index % metrics.points.length]! });
    }
  }
  result.push(pointAtRingPosition(metrics, normalizedEnd));
  return dedupePoints(result);
}

export function dedupePoints(points: readonly Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) <= 1e-6) continue;
    result.push({ ...point });
  }
  return removeClosingDuplicate(result);
}

export function removeClosingDuplicate(points: readonly Point[]): Point[] {
  const result = points.map((point) => ({ ...point }));
  const first = result[0];
  const last = result.at(-1);
  if (first && last && result.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) result.pop();
  return result;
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

function pointAtRingPosition(metrics: RingMetrics, position: number): Point {
  const normalized = normalizeRingPosition(position, metrics.total);
  for (let index = 0; index < metrics.points.length; index += 1) {
    const startPosition = metrics.cumulative[index]!;
    const endPosition = metrics.cumulative[index + 1]!;
    if (normalized > endPosition && index < metrics.points.length - 1) continue;
    const length = endPosition - startPosition;
    const ratio = length <= 0 ? 0 : (normalized - startPosition) / length;
    const start = metrics.points[index]!;
    const end = metrics.points[(index + 1) % metrics.points.length]!;
    return { x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio };
  }
  return { ...metrics.points[0]! };
}

function normalizeRingPosition(position: number, total: number): number {
  const normalized = position % total;
  return normalized < 0 ? normalized + total : normalized;
}

function cross(leftX: number, leftY: number, rightX: number, rightY: number): number {
  return leftX * rightY - leftY * rightX;
}
