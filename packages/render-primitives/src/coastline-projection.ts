import { PackedRTree, type Point } from "@wc2/domain";
import type { BoundaryPolyline } from "./smoothed-boundaries";
import { projectPointToSegment } from "./path-geometry";

export interface CoastlineProjection {
  pathId: number;
  segmentIndex: number;
  ratio: number;
  point: Point;
  distance: number;
}

interface SourceSegment { pathId: number; index: number; start: Point; end: Point; order: number }

 
export class CoastlineProjectionIndex {
  private readonly index: PackedRTree<SourceSegment>;

  constructor(private readonly lines: readonly BoundaryPolyline[]) {
    let order = 0;
    this.index = new PackedRTree(lines.flatMap((line, pathId) => {
      const points = line.source?.points ?? line.points;
      return points.slice(0, line.closed ? undefined : -1).map((start, index) => {
        const end = points[(index + 1) % points.length]!;
        return { bounds: { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
          width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) },
          value: { pathId, index, start, end, order: order++ } };
      });
    }));
  }

  nearbyPathIds(point: Point, sourceDistance: number): number[] {
    return [...new Set(this.index.search({ x: point.x - sourceDistance, y: point.y - sourceDistance,
      width: sourceDistance * 2, height: sourceDistance * 2 }).map(segment => segment.pathId))].sort((a, b) => a - b);
  }

  project(point: Point, sourceDistance: number, pathId?: number): CoastlineProjection | null {
    let best: CoastlineProjection | null = null;
    let bestOrder = Infinity;
    for (const segment of this.index.search({ x: point.x - sourceDistance, y: point.y - sourceDistance,
      width: sourceDistance * 2, height: sourceDistance * 2 })) {
      if (pathId !== undefined && segment.pathId !== pathId) continue;
      const hit = projectPointToSegment(point, segment.start, segment.end);
      if (hit.distance > sourceDistance || best && (hit.distance > best.distance ||
        hit.distance === best.distance && segment.order >= bestOrder)) continue;
      const line = this.lines[segment.pathId]!;
      let index = segment.index, ratio = hit.ratio;
      if (line.source) {
        const { distances, positions } = line.source;
        let position = distances[index]! + (distances[index + 1]! - distances[index]!) * ratio;
        const total = distances[distances.length - 1]!;
        const first = positions[0]!;
        if (line.closed) position += Math.ceil((first - position) / total) * total;
        let left = 0, right = positions.length;
        while (left < right) {
          const middle = (left + right) >>> 1;
          if (positions[middle]! <= position) left = middle + 1;
          else right = middle;
        }
        index = Math.max(0, Math.min(positions.length - (line.closed ? 1 : 2), left - 1));
        const start = positions[index]!;
        const end = index + 1 < positions.length ? positions[index + 1]! : first + total;
        ratio = end > start ? Math.max(0, Math.min(1, (position - start) / (end - start))) : 0;
      }
      const start = line.points[index]!, end = line.points[(index + 1) % line.points.length]!;
      best = { pathId: segment.pathId, segmentIndex: index, ratio, distance: hit.distance,
        point: { x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio } };
      bestOrder = segment.order;
    }
    return best;
  }
}
