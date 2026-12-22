import type { MapVectorBoundary, Point } from "./types";
import {
  DEFAULT_TOPOLOGY_TOLERANCE,
  addIndex,
  normalizePolyline,
  pointsBounds,
  pointsNear,
  registerCanonicalPoint,
  removeClosingPoint,
  resolveCanonicalPoints,
  topologyPointKey,
  type CanonicalPointAccumulator
} from "./vector-topology-geometry";

interface BoundaryPart {
  boundary: MapVectorBoundary;
  index: number;
  points: Point[];
  startKey: string;
  endKey: string;
}

export function coalesceMapVectorBoundaries(
  boundaries: readonly MapVectorBoundary[],
  tolerance = DEFAULT_TOPOLOGY_TOLERANCE
): MapVectorBoundary[] {
  const results: Array<{ index: number; boundary: MapVectorBoundary }> = [];
  const groups = new Map<string, BoundaryPart[]>();
  const seenOpenPaths = new Set<string>();
  for (let index = 0; index < boundaries.length; index += 1) {
    const boundary = boundaries[index]!;
    const points = normalizePolyline(boundary.points, boundary.closed, tolerance);
    if (boundary.closed || points.length >= 3 && pointsNear(points[0]!, points.at(-1)!, tolerance)) {
      const closedPoints = removeClosingPoint(points, tolerance);
      if (closedPoints.length >= 3) {
        results.push({
          index,
          boundary: { ...boundary, points: closedPoints, bounds: pointsBounds(closedPoints), closed: true }
        });
      }
      continue;
    }
    if (points.length < 2) continue;
    const pairKey = areaPairKey(boundary.areaA, boundary.areaB);
    const pathKey = `${pairKey}:${openPathKey(points, tolerance)}`;
    if (seenOpenPaths.has(pathKey)) continue;
    seenOpenPaths.add(pathKey);
    const part: BoundaryPart = {
      boundary,
      index,
      points,
      startKey: topologyPointKey(points[0]!, tolerance),
      endKey: topologyPointKey(points.at(-1)!, tolerance)
    };
    
    
    const provenance = boundary.id.startsWith('raster-outline:shared:arc-v1:') ? 'arc-v1'
      : boundary.id.startsWith('raster-outline:shared:') ? 'raster-legacy'
      : boundary.id.startsWith('source-coast:brush:arc-v1:') ? 'brush-arc-v1'
      : boundary.id.startsWith('source-coast:brush:') ? 'brush-grid' : 'source';
    const groupKey = `${pairKey}:${provenance}`;
    const group = groups.get(groupKey) ?? [];
    group.push(part);
    groups.set(groupKey, group);
  }

  for (const parts of groups.values()) results.push(...coalesceBoundaryGroup(parts, tolerance));
  results.sort((left, right) => left.index - right.index);
  return results.map((entry) => entry.boundary);
}

function coalesceBoundaryGroup(
  parts: readonly BoundaryPart[],
  tolerance: number
): Array<{ index: number; boundary: MapVectorBoundary }> {
  const endpointParts = new Map<string, number[]>();
  const pointAccumulators = new Map<string, CanonicalPointAccumulator>();
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    addIndex(endpointParts, part.startKey, index);
    addIndex(endpointParts, part.endKey, index);
    registerCanonicalPoint(pointAccumulators, part.points[0]!, tolerance);
    registerCanonicalPoint(pointAccumulators, part.points.at(-1)!, tolerance);
  }
  const canonicalPoints = resolveCanonicalPoints(pointAccumulators);
  const visited = new Set<number>();
  const result: Array<{ index: number; boundary: MapVectorBoundary }> = [];

  
  
  const seeds = parts.map((part, index) => ({ index, open:
    endpointParts.get(part.startKey)!.length !== 2 || endpointParts.get(part.endKey)!.length !== 2 }));
  seeds.sort((a, b) => Number(b.open) - Number(a.open));
  for (const { index: seedIndex } of seeds) {
    if (visited.has(seedIndex)) continue;
    const seed = parts[seedIndex]!;
    const startKey = (endpointParts.get(seed.startKey)?.length ?? 0) !== 2
      ? seed.startKey
      : (endpointParts.get(seed.endKey)?.length ?? 0) !== 2
        ? seed.endKey
        : seed.startKey;
    const seedOriented = orientBoundaryPart(seed, startKey, canonicalPoints);
    const chainPoints = seedOriented.points;
    const sourceIndexes = [seedIndex];
    visited.add(seedIndex);
    let endKey = seedOriented.endKey;

    while (endKey !== startKey) {
      const incident = endpointParts.get(endKey) ?? [];
      if (incident.length !== 2) break;
      const nextIndex = incident.find((candidate) => !visited.has(candidate));
      if (nextIndex === undefined) break;
      const next = orientBoundaryPart(parts[nextIndex]!, endKey, canonicalPoints);
      chainPoints.push(...next.points.slice(1));
      sourceIndexes.push(nextIndex);
      visited.add(nextIndex);
      endKey = next.endKey;
    }

    const closed = endKey === startKey;
    const normalizedPoints = closed ? removeClosingPoint(chainPoints, tolerance) : chainPoints;
    if (normalizedPoints.length < (closed ? 3 : 2)) continue;
    const sourcePartIndex = sourceIndexes.reduce((best, index) =>
      parts[index]!.index < parts[best]!.index ? index : best, sourceIndexes[0]!);
    const source = parts[sourcePartIndex]!;
    result.push({
      index: source.index,
      boundary: {
        ...source.boundary,
        points: normalizedPoints,
        bounds: pointsBounds(normalizedPoints),
        closed
      }
    });
  }
  return result;
}

function orientBoundaryPart(
  part: BoundaryPart,
  startKey: string,
  canonicalPoints: ReadonlyMap<string, Point>
): { points: Point[]; endKey: string } {
  const reversed = part.endKey === startKey;
  const points = reversed
    ? [...part.points].reverse().map((point) => ({ ...point }))
    : part.points.map((point) => ({ ...point }));
  const endKey = reversed ? part.startKey : part.endKey;
  points[0] = { ...canonicalPoints.get(startKey)! };
  points[points.length - 1] = { ...canonicalPoints.get(endKey)! };
  return { points, endKey };
}

function openPathKey(points: readonly Point[], tolerance: number): string {
  const keys = points.map((point) => topologyPointKey(point, tolerance));
  const forward = keys.join("|");
  const reverse = [...keys].reverse().join("|");
  return forward < reverse ? forward : reverse;
}

function areaPairKey(areaA: number, areaB: number): string {
  return areaA < areaB ? `${areaA}:${areaB}` : `${areaB}:${areaA}`;
}
