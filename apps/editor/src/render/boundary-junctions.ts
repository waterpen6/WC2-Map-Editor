import { PackedRTree, type MapDocument, type MapVectorBoundary, type Point } from "@wc2/domain";
import { mapVectorBoundaryKind, type BoundaryPolyline, type MapBoundaryKind } from "@wc2/render-primitives";

interface Junction {
  point: Point;
  areaA: number;
  areaB: number;
}

 
export function joinRasterBoundaryEndpoints(
  map: MapDocument,
  polylines: readonly BoundaryPolyline[],
  boundaries: readonly MapVectorBoundary[],
  kind: MapBoundaryKind
): BoundaryPolyline[] {
  const tolerance = map.gridSize * 2;
  const junctions: Junction[] = [];
  for (const boundary of boundaries) {
    if (boundary.closed || boundary.points.length < 2 || mapVectorBoundaryKind(map, boundary) !== kind) continue;
    for (const point of [boundary.points[0]!, boundary.points.at(-1)!]) {
      junctions.push({ point, areaA: boundary.areaA, areaB: boundary.areaB });
    }
  }
  if (junctions.length === 0) return [...polylines];
  const index = new PackedRTree(junctions.map((junction) => ({
    bounds: { x: junction.point.x, y: junction.point.y, width: 0, height: 0 },
    value: junction
  })));
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const snap = (point: Point): Point => {
    const candidates = index.search({ x: point.x - tolerance, y: point.y - tolerance,
      width: tolerance * 2, height: tolerance * 2 });
    if (candidates.length === 0) return point;
    const owners = new Set<number>();
    const cellX = Math.floor(point.x / map.gridSize);
    const cellY = Math.floor(point.y / map.gridSize);
    for (let y = Math.max(0, cellY - 2); y <= Math.min(gridHeight - 1, cellY + 1); y += 1) {
      for (let x = cellX - 2; x <= cellX + 1; x += 1) {
        const column = map.wrapX ? (x % gridWidth + gridWidth) % gridWidth : x;
        if (column >= 0 && column < gridWidth) owners.add(map.areaIds[y * gridWidth + column] ?? -1);
      }
    }
    let nearest = point;
    let distance = tolerance;
    for (const junction of candidates) {
      
      if (!owners.has(junction.areaA) || !owners.has(junction.areaB)) continue;
      const candidateDistance = Math.hypot(point.x - junction.point.x, point.y - junction.point.y);
      if (candidateDistance >= distance) continue;
      nearest = junction.point;
      distance = candidateDistance;
    }
    return nearest;
  };
  return polylines.map((polyline) => {
    if (polyline.closed || polyline.points.length < 2) return polyline;
    const start = snap(polyline.points[0]!);
    const end = snap(polyline.points.at(-1)!);
    if (start === polyline.points[0] && end === polyline.points.at(-1)) return polyline;
    if (polyline.points.length === 2 && Math.hypot(start.x - end.x, start.y - end.y) <= 1e-6) return polyline;
    const points = [...polyline.points];
    points[0] = { ...start };
    points[points.length - 1] = { ...end };
    return { ...polyline, points };
  });
}
