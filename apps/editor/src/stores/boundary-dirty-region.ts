import {
  mapContentLayer,
  type MapDocument,
  type Point,
  type RasterChange,
  type Rect
} from "@wc2/domain";

export interface GeometryDirtyRegion {
  mapUid: string;
  revision: number;
  bounds: Rect;
  rasterBounds?: Rect;
}

export function paddedAreaBounds(map: MapDocument, areaId: number): Rect | undefined {
  if (map.wrapX) return undefined;
  const bounds = map.areas[areaId]?.bounds;
  if (!bounds) return undefined;
  const padding = map.gridSize * 2;
  const left = Math.max(0, bounds.x - padding);
  const top = Math.max(0, bounds.y - padding);
  const right = Math.min(map.width, bounds.x + bounds.width + padding);
  const bottom = Math.min(map.height, bounds.y + bounds.height + padding);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function rasterChangesBounds(map: MapDocument, changes: readonly RasterChange[]): Rect | null {
  if (changes.length === 0) return null;
  const gridWidth = map.width / map.gridSize;
  let minX = gridWidth;
  let minY = map.height / map.gridSize;
  let maxX = -1;
  let maxY = -1;
  for (const change of changes) {
    if (change.index < 0 || change.index >= map.areaIds.length) continue;
    const x = change.index % gridWidth;
    const y = Math.floor(change.index / gridWidth);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (maxX < minX || maxY < minY) return null;
  return paddedGeometryBounds(
    map,
    minX * map.gridSize,
    minY * map.gridSize,
    (maxX + 1) * map.gridSize,
    (maxY + 1) * map.gridSize
  );
}

export function splitBoundaryBounds(
  map: MapDocument,
  splits: readonly { points: readonly Point[]; boundaryPoints?: readonly Point[] }[]
): Rect | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const split of splits) {
    for (const point of split.boundaryPoints ?? split.points) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }
  return Number.isFinite(minX)
    ? paddedGeometryBounds(map, minX, minY, maxX, maxY)
    : null;
}

export function sharedBoundaryBounds(
  map: MapDocument,
  changes: readonly RasterChange[],
  survivorId: number,
  removedId: number
): Rect | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const includePoint = (x: number, y: number): void => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const boundary of mapContentLayer(map)?.vectorBoundaries ?? []) {
    const matches = boundary.areaA === survivorId && boundary.areaB === removedId ||
      boundary.areaA === removedId && boundary.areaB === survivorId;
    if (!matches) continue;
    includePoint(boundary.bounds.x, boundary.bounds.y);
    includePoint(boundary.bounds.x + boundary.bounds.width, boundary.bounds.y + boundary.bounds.height);
  }

  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  for (const change of changes) {
    const x = change.index % gridWidth;
    const y = Math.floor(change.index / gridWidth);
    const left = x > 0 ? change.index - 1 : map.wrapX ? change.index + gridWidth - 1 : -1;
    const right = x + 1 < gridWidth ? change.index + 1 : map.wrapX ? change.index - gridWidth + 1 : -1;
    const top = y > 0 ? change.index - gridWidth : -1;
    const bottom = y + 1 < gridHeight ? change.index + gridWidth : -1;
    if (left >= 0 && map.areaIds[left] === survivorId) {
      includePoint(x * map.gridSize, y * map.gridSize);
      includePoint(x * map.gridSize, (y + 1) * map.gridSize);
    }
    if (right >= 0 && map.areaIds[right] === survivorId) {
      includePoint((x + 1) * map.gridSize, y * map.gridSize);
      includePoint((x + 1) * map.gridSize, (y + 1) * map.gridSize);
    }
    if (top >= 0 && map.areaIds[top] === survivorId) {
      includePoint(x * map.gridSize, y * map.gridSize);
      includePoint((x + 1) * map.gridSize, y * map.gridSize);
    }
    if (bottom >= 0 && map.areaIds[bottom] === survivorId) {
      includePoint(x * map.gridSize, (y + 1) * map.gridSize);
      includePoint((x + 1) * map.gridSize, (y + 1) * map.gridSize);
    }
  }
  return Number.isFinite(minX)
    ? paddedGeometryBounds(map, minX, minY, maxX, maxY)
    : null;
}

function paddedGeometryBounds(map: MapDocument, minX: number, minY: number, maxX: number, maxY: number): Rect {
  const padding = map.gridSize * 4;
  const left = Math.max(0, minX - padding);
  const top = Math.max(0, minY - padding);
  const right = Math.min(map.width, maxX + padding);
  const bottom = Math.min(map.height, maxY + padding);
  return { x: left, y: top, width: right - left, height: bottom - top };
}
