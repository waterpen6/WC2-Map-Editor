import {
  gridDimensions,
  mapVectorBoundaries,
  type MapDocument,
  type Point
} from "@wc2/domain";

export interface BoundaryHighlightPolyline {
  points: readonly Point[];
  closed: boolean;
}

export interface BoundaryHighlightSegment {
  start: Point;
  end: Point;
}

export interface BoundaryHighlight {
  areaA: number;
  areaB: number;
  polylines: readonly BoundaryHighlightPolyline[];
  segments: readonly BoundaryHighlightSegment[];
}

export function createBoundaryHighlight(
  map: MapDocument,
  areaA: number,
  areaB: number
): BoundaryHighlight | null {
  if (areaA < 0 || areaB < 0 || areaA === areaB || !map.areas[areaA] || !map.areas[areaB]) {
    return null;
  }
  const matchesPair = (left: number, right: number): boolean =>
    left === areaA && right === areaB || left === areaB && right === areaA;
  const polylines = mapVectorBoundaries(map)
    .filter((boundary) => matchesPair(boundary.areaA, boundary.areaB))
    .map((boundary) => ({ points: boundary.points, closed: boundary.closed }));
  if (polylines.length > 0) {
    return { areaA, areaB, polylines, segments: [] };
  }
  const segments = collectRasterBoundarySegments(map, areaA, areaB);
  return segments.length > 0 ? { areaA, areaB, polylines: [], segments } : null;
}

function collectRasterBoundarySegments(
  map: MapDocument,
  areaA: number,
  areaB: number
): BoundaryHighlightSegment[] {
  const boundsA = map.areas[areaA]!.bounds;
  const boundsB = map.areas[areaB]!.bounds;
  const sourceId = boundsA.width * boundsA.height <= boundsB.width * boundsB.height ? areaA : areaB;
  const targetId = sourceId === areaA ? areaB : areaA;
  const sourceBounds = map.areas[sourceId]!.bounds;
  const grid = gridDimensions(map);
  const startY = Math.max(0, Math.floor(sourceBounds.y / map.gridSize));
  const endY = Math.min(grid.height, Math.ceil((sourceBounds.y + sourceBounds.height) / map.gridSize));
  const rawStartX = Math.floor(sourceBounds.x / map.gridSize);
  const columnCount = Math.min(grid.width, Math.max(1, Math.ceil(sourceBounds.width / map.gridSize)));
  const startX = map.wrapX
    ? (rawStartX % grid.width + grid.width) % grid.width
    : Math.max(0, rawStartX);
  const segments: BoundaryHighlightSegment[] = [];
  const areaAt = (x: number, y: number): number => {
    if (y < 0 || y >= grid.height) return -1;
    if (map.wrapX) x = (x % grid.width + grid.width) % grid.width;
    if (x < 0 || x >= grid.width) return -1;
    return map.areaIds[y * grid.width + x] ?? -1;
  };
  const vertical = (x: number, y: number): void => {
    segments.push({
      start: { x: x * map.gridSize, y: y * map.gridSize },
      end: { x: x * map.gridSize, y: (y + 1) * map.gridSize }
    });
  };
  const horizontal = (x: number, y: number): void => {
    segments.push({
      start: { x: x * map.gridSize, y: y * map.gridSize },
      end: { x: (x + 1) * map.gridSize, y: y * map.gridSize }
    });
  };

  for (let y = startY; y < endY; y += 1) {
    for (let offsetX = 0; offsetX < columnCount; offsetX += 1) {
      const cursorX = startX + offsetX;
      const x = map.wrapX ? cursorX % grid.width : cursorX;
      if (x < 0 || x >= grid.width || areaAt(x, y) !== sourceId) continue;
      if (areaAt(x - 1, y) === targetId) vertical(x, y);
      if (areaAt(x + 1, y) === targetId) vertical(x + 1, y);
      if (areaAt(x, y - 1) === targetId) horizontal(x, y);
      if (areaAt(x, y + 1) === targetId) horizontal(x, y + 1);
    }
  }
  return segments;
}
