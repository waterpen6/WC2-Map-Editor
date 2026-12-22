import {
  MAX_NATIVE_AREA_ID,
  type MapDocument,
  type Point,
  type RasterChange,
  type Rect,
  type TerrainType
} from "./types";
import { areaCellCounts, edgeKey, gridDimensions } from "./topology";

export interface AreaCapacityMerge {
  survivorAreaId: number;
  removedAreaId: number;
  changes: RasterChange[];
}

interface CapacityMergeCandidate {
  areaId: number;
  cellCount: number;
  distance: number;
  distanceBucket: number;
}

export function createAreaMergeChanges(
  map: MapDocument,
  survivorId: number,
  removedId: number
): RasterChange[] {
  const removed = map.areas[removedId];
  if (survivorId === removedId || !map.areas[survivorId] || !removed) return [];
  const grid = gridDimensions(map);
  const startY = Math.max(0, Math.floor(removed.bounds.y / map.gridSize));
  const endY = Math.min(grid.height, Math.ceil((removed.bounds.y + removed.bounds.height) / map.gridSize));
  const rawStartX = Math.floor(removed.bounds.x / map.gridSize);
  const columnCount = Math.min(grid.width, Math.max(1, Math.ceil(removed.bounds.width / map.gridSize)));
  const startX = map.wrapX
    ? ((rawStartX % grid.width) + grid.width) % grid.width
    : Math.max(0, rawStartX);
  const endX = map.wrapX ? startX + columnCount : Math.min(grid.width, startX + columnCount);
  const changes: RasterChange[] = [];
  for (let y = startY; y < endY; y += 1) {
    for (let cursorX = startX; cursorX < endX; cursorX += 1) {
      const x = map.wrapX ? cursorX % grid.width : cursorX;
      const index = y * grid.width + x;
      if (map.areaIds[index] === removedId) changes.push({ index, before: removedId, after: survivorId });
    }
  }
  return changes;
}

export function createAreaGroupMergeChanges(
  map: MapDocument,
  survivorId: number,
  areaIds: Iterable<number>
): RasterChange[] {
  if (!map.areas[survivorId]) return [];
  const removedIds = [...new Set(areaIds)]
    .filter((areaId) => areaId !== survivorId && Boolean(map.areas[areaId]))
    .sort((left, right) => left - right);
  return removedIds.flatMap((removedId) => createAreaMergeChanges(map, survivorId, removedId));
}

export function createAreaCapacityMerges(
  map: MapDocument,
  points: readonly Point[],
  protectedAreaIds: ReadonlySet<number>,
  requiredMergeCount: number
): AreaCapacityMerge[] {
  if (requiredMergeCount <= 0) return [];
  const cellCounts = areaCellCounts(map);
  const referencePoints = capacityReferencePoints(points);
  const blockedEdges = new Set(map.blockedEdges);
  const candidates = Object.keys(map.areas)
    .map(Number)
    .filter((areaId) =>
      Number.isInteger(areaId) &&
      areaId >= 0 &&
      areaId <= MAX_NATIVE_AREA_ID &&
      !protectedAreaIds.has(areaId) &&
      (cellCounts.get(areaId) ?? 0) > 0
    )
    .map((areaId): CapacityMergeCandidate => {
      const distance = areaDistanceToStroke(map, map.areas[areaId]!.bounds, referencePoints);
      return {
        areaId,
        cellCount: cellCounts.get(areaId) ?? 0,
        distance,
        distanceBucket: Math.floor(distance / Math.max(1, map.gridSize * 4))
      };
    })
    .sort((left, right) =>
      left.distanceBucket - right.distanceBucket ||
      left.cellCount - right.cellCount ||
      left.distance - right.distance ||
      left.areaId - right.areaId
    );

  const removedAreaIds = new Set<number>();
  const survivorAreaIds = new Set<number>();
  const merges: AreaCapacityMerge[] = [];
  for (const candidate of candidates) {
    if (survivorAreaIds.has(candidate.areaId)) continue;
    const survivorAreaId = selectCapacityMergeSurvivor(
      map,
      candidate.areaId,
      cellCounts,
      protectedAreaIds,
      removedAreaIds,
      survivorAreaIds,
      blockedEdges
    );
    if (survivorAreaId === null) continue;
    const changes = createAreaMergeChanges(map, survivorAreaId, candidate.areaId);
    if (changes.length === 0) continue;
    merges.push({
      survivorAreaId,
      removedAreaId: candidate.areaId,
      changes
    });
    removedAreaIds.add(candidate.areaId);
    survivorAreaIds.add(survivorAreaId);
    if (merges.length >= requiredMergeCount) break;
  }
  return merges;
}

function selectCapacityMergeSurvivor(
  map: MapDocument,
  removedAreaId: number,
  cellCounts: ReadonlyMap<number, number>,
  protectedAreaIds: ReadonlySet<number>,
  removedAreaIds: ReadonlySet<number>,
  survivorAreaIds: ReadonlySet<number>,
  blockedEdges: ReadonlySet<string>
): number | null {
  const terrain = map.areas[removedAreaId]?.terrain;
  const candidates = (map.adjacency[removedAreaId] ?? []).filter((areaId) =>
    areaId !== removedAreaId &&
    Boolean(map.areas[areaId]) &&
    !removedAreaIds.has(areaId) &&
    (cellCounts.get(areaId) ?? 0) > 0
  );
  candidates.sort((left, right) =>
    capacityMergeTier(map, removedAreaId, left, terrain, blockedEdges) -
      capacityMergeTier(map, removedAreaId, right, terrain, blockedEdges) ||
    Number(protectedAreaIds.has(left)) - Number(protectedAreaIds.has(right)) ||
    Number(!survivorAreaIds.has(left)) - Number(!survivorAreaIds.has(right)) ||
    (cellCounts.get(right) ?? 0) - (cellCounts.get(left) ?? 0) ||
    left - right
  );
  return candidates[0] ?? null;
}

function capacityMergeTier(
  map: MapDocument,
  removedAreaId: number,
  survivorAreaId: number,
  terrain: TerrainType | undefined,
  blockedEdges: ReadonlySet<string>
): number {
  const sameTerrain = map.areas[survivorAreaId]?.terrain === terrain;
  const blocked = blockedEdges.has(edgeKey(removedAreaId, survivorAreaId));
  if (sameTerrain && !blocked) return 0;
  if (!blocked) return 1;
  return sameTerrain ? 2 : 3;
}

function capacityReferencePoints(points: readonly Point[]): Point[] {
  if (points.length <= 256) return points.map((point) => ({ ...point }));
  const result: Point[] = [];
  const step = (points.length - 1) / 255;
  for (let index = 0; index < 256; index += 1) {
    const point = points[Math.round(index * step)]!;
    const previous = result.at(-1);
    if (!previous || previous.x !== point.x || previous.y !== point.y) result.push({ ...point });
  }
  return result;
}

function areaDistanceToStroke(
  map: MapDocument,
  bounds: Rect,
  points: readonly Point[]
): number {
  if (points.length === 0) return Number.POSITIVE_INFINITY;
  const radius = Math.hypot(bounds.width, bounds.height) / 2;
  const centerY = bounds.y + bounds.height / 2;
  const baseCenterX = bounds.x + bounds.width / 2;
  const centerXs = map.wrapX
    ? [baseCenterX - map.width, baseCenterX, baseCenterX + map.width]
    : [baseCenterX];
  let distance = Number.POSITIVE_INFINITY;
  for (const centerX of centerXs) {
    const center = { x: centerX, y: centerY };
    if (points.length === 1) {
      distance = Math.min(distance, Math.hypot(center.x - points[0]!.x, center.y - points[0]!.y));
      continue;
    }
    for (let index = 1; index < points.length; index += 1) {
      distance = Math.min(distance, pointToSegmentDistance(center, points[index - 1]!, points[index]!));
    }
  }
  return Math.max(0, distance - radius);
}

function pointToSegmentDistance(point: Point, start: Point, end: Point): number {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const ratio = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared));
  return Math.hypot(
    point.x - (start.x + deltaX * ratio),
    point.y - (start.y + deltaY * ratio)
  );
}
