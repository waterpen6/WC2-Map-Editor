import {
  MAX_NATIVE_AREA_ID,
  type LineworkStroke,
  type MapDocument,
  type Point,
  type RasterChange,
  type Rect
} from "./types";
import {
  areaCellCounts,
  gridDimensions
} from "./topology";
import { mapVectorBoundaries, vectorAreaAtPoint } from "./vector-topology";
import { minimumSplitAreaCells, shouldAutoCloseSplitStroke } from "./area-split-policy";
import { completeAreaSplitCells } from "./area-split-completion";
import { areaSplitWorkspace } from "./area-split-workspace";
import {
  createAreaCapacityMerges,
  createAreaMergeChanges,
  type AreaCapacityMerge
} from "./area-capacity";

const MAX_LINEWORK_POINTS = 20_000;
const OPEN_STROKE_BOUNDARY_SNAP_GRID_DISTANCE = 1.25;

export interface BoundaryHit {
  areaA: number;
  areaB: number;
  distance: number;
  segment: { start: Point; end: Point };
}

export type SplitFailureReason =
  | "stroke-too-short"
  | "outside-area"
  | "crosses-multiple-areas"
  | "open-line-must-touch-boundary"
  | "line-does-not-split"
  | "area-too-small"
  | "area-capacity";

export interface AreaSplitFailure {
  ok: false;
  reason: SplitFailureReason;
  requiredAreaIds?: number;
  availableAreaIds?: number;
}

export type AreaSplitResult = {
  ok: true;
  changes: RasterChange[];
  sourceAreaId: number;
  newAreaId: number;
  closed: boolean;
  points: Point[];
  boundaryPoints?: Point[];
  rasterTopology?: boolean;
} | AreaSplitFailure;

export type SuccessfulAreaSplit = Extract<AreaSplitResult, { ok: true }>;

export type AreaSplitBatchResult = {
  ok: true;
  changes: RasterChange[];
  splits: SuccessfulAreaSplit[];
  areaIdsAfter: Int16Array;
  capacityMerges: AreaCapacityMerge[];
} | AreaSplitFailure;

export type LineworkFillFailureReason = "outside-map" | "no-linework-boundary" | "area-capacity";

export type LineworkFillResult = {
  ok: true;
  changes: RasterChange[];
  targetAreaId: number;
  inheritFromAreaId?: number;
  reusesExistingArea: boolean;
  touchesAreaBoundary: boolean;
  usedStrokeIds: string[];
} | {
  ok: false;
  reason: LineworkFillFailureReason;
};

export interface EnclosedLineworkRegion {
  cells: number[];
  seed: Point;
  strokeIds: string[];
}

function cellIndex(map: MapDocument, x: number, y: number): number {
  const grid = gridDimensions(map);
  if (y < 0 || y >= grid.height) return -1;
  if (map.wrapX) x = (x + grid.width) % grid.width;
  if (x < 0 || x >= grid.width) return -1;
  return y * grid.width + x;
}

function areaAtCell(map: MapDocument, x: number, y: number): number {
  const index = cellIndex(map, x, y);
  return index < 0 ? -1 : map.areaIds[index] ?? -1;
}

export function areaAtPoint(map: MapDocument, point: Point): number {
  if (point.y < 0 || point.y >= map.height) return -1;
  let x = point.x;
  if (map.wrapX) x = ((x % map.width) + map.width) % map.width;
  if (x < 0 || x >= map.width) return -1;
  const vectorAreaId = vectorAreaAtPoint(map, { x, y: point.y });
  if (vectorAreaId !== null && map.areas[vectorAreaId]) return vectorAreaId;
  return areaAtCell(map, Math.floor(x / map.gridSize), Math.floor(point.y / map.gridSize));
}

export function createLineworkStroke(
  map: Pick<MapDocument, "width" | "height" | "gridSize">,
  points: readonly Point[],
  id: string,
  minimumPointDistance = map.gridSize * 0.25
): LineworkStroke | null {
  if (points.length < 2) return null;
  let normalized: Point[] = [];
  const minimumDistance = Math.max(0, minimumPointDistance);
  const normalizePoint = (point: Point): Point | null => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    return {
      x: Math.max(0, Math.min(map.width, point.x)),
      y: Math.max(0, Math.min(map.height, point.y))
    };
  };
  for (const point of points) {
    const current = normalizePoint(point);
    if (!current) continue;
    const previous = normalized.at(-1);
    if (!previous || (current.x !== previous.x || current.y !== previous.y)
      && Math.hypot(current.x - previous.x, current.y - previous.y) >= minimumDistance) {
      normalized.push(current);
    }
  }
  const last = normalizePoint(points.at(-1)!);
  const recordedLast = normalized.at(-1);
  if (last && (!recordedLast || recordedLast.x !== last.x || recordedLast.y !== last.y)) {
    normalized.push(last);
  }
  
  
  if (minimumDistance > 0 && normalized.length > MAX_LINEWORK_POINTS) {
    normalized = simplifyLineworkPoints(normalized, map.gridSize * 0.1);
    if (normalized.length > MAX_LINEWORK_POINTS) return null;
  }
  if (normalized.length < 2) return null;

  const bounds: Rect = { x: normalized[0]!.x, y: normalized[0]!.y, width: 0, height: 0 };
  let maxX = bounds.x;
  let maxY = bounds.y;
  for (const point of normalized) {
    bounds.x = Math.min(bounds.x, point.x);
    bounds.y = Math.min(bounds.y, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  bounds.width = maxX - bounds.x;
  bounds.height = maxY - bounds.y;
  return {
    id,
    points: normalized,
    bounds,
    closed: isClosedStroke(map, normalized)
  };
}


export function eraseLineworkStrokesAt(
  map: Pick<MapDocument, "width" | "height" | "gridSize">,
  strokes: readonly LineworkStroke[],
  center: Point,
  radius: number
): { strokes: LineworkStroke[]; changed: boolean } {
  const eraseRadius = Math.max(0.5, radius);
  const next: LineworkStroke[] = [];
  let changed = false;
  for (const stroke of strokes) {
    const fragments = eraseLineworkStrokeAt(map, stroke, center, eraseRadius);
    if (fragments === null) {
      next.push(stroke);
      continue;
    }
    changed = true;
    next.push(...fragments);
  }
  return { strokes: next, changed };
}

function eraseLineworkStrokeAt(
  map: Pick<MapDocument, "width" | "height" | "gridSize">,
  stroke: LineworkStroke,
  center: Point,
  radius: number
): LineworkStroke[] | null {
  if (
    center.x < stroke.bounds.x - radius ||
    center.y < stroke.bounds.y - radius ||
    center.x > stroke.bounds.x + stroke.bounds.width + radius ||
    center.y > stroke.bounds.y + stroke.bounds.height + radius
  ) return null;

  const points = stroke.closed ? stripClosingDuplicate(stroke.points) : stroke.points.map((point) => ({ ...point }));
  if (points.length < 2) return null;
  const segmentCount = stroke.closed ? points.length : points.length - 1;
  const parts: Point[][] = [];
  let current: Point[] | null = null;
  let touched = false;

  const pushPart = (part: Point[]): void => {
    if (part.length >= 2) parts.push(part);
  };

  const appendOutside = (start: Point, end: Point): void => {
    if (!current) {
      current = [{ ...start }, { ...end }];
      return;
    }
    const tail = current.at(-1)!;
    if (Math.hypot(tail.x - start.x, tail.y - start.y) <= 1e-6) current.push({ ...end });
    else {
      pushPart(current);
      current = [{ ...start }, { ...end }];
    }
  };

  for (let index = 0; index < segmentCount; index += 1) {
    const start = points[index]!;
    const end = points[(index + 1) % points.length]!;
    const outside = outsideSegmentParts(start, end, center, radius);
    if (outside.length === 0) {
      touched = true;
      if (current) {
        pushPart(current);
        current = null;
      }
      continue;
    }
    if (outside.length < 2 || outside.some(([left, right]) =>
      Math.hypot(left.x - start.x, left.y - start.y) > 1e-6 ||
      Math.hypot(right.x - end.x, right.y - end.y) > 1e-6
    )) touched = true;
    for (const [left, right] of outside) appendOutside(left, right);
  }
  if (current) pushPart(current);

  if (stroke.closed && parts.length >= 2) {
    const first = parts[0]!;
    const last = parts.at(-1)!;
    if (Math.hypot(first[0]!.x - last.at(-1)!.x, first[0]!.y - last.at(-1)!.y) <= 1e-6) {
      parts[0] = [...last.slice(0, -1), ...first];
      parts.pop();
    }
  }

  if (!touched) return null;
  if (parts.length === 0) return [];

  const minimumDistance = Math.max(0.35, map.gridSize * 0.12);
  const fragments: LineworkStroke[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const fragment = createLineworkStroke(
      map,
      parts[index]!,
      `${stroke.id}#${index}`,
      minimumDistance
    );
    if (fragment) {
      fragment.closed = false;
      fragments.push(fragment);
    }
  }
  return fragments;
}

function outsideSegmentParts(
  start: Point,
  end: Point,
  center: Point,
  radius: number
): Array<[Point, Point]> {
  const startInside = pointInCircle(start, center, radius);
  const endInside = pointInCircle(end, center, radius);
  const hits = circleSegmentIntersections(start, end, center, radius);
  if (!startInside && !endInside) {
    if (hits.length < 2) return [[start, end]];
    return [
      [start, pointOnSegment(start, end, hits[0]!)],
      [pointOnSegment(start, end, hits[1]!), end]
    ];
  }
  if (startInside && endInside) {
    if (hits.length < 2) return [];
    return [[pointOnSegment(start, end, hits[0]!), pointOnSegment(start, end, hits[1]!)]];
  }
  if (startInside && !endInside) {
    const ratio = hits[0] ?? 0;
    return [[pointOnSegment(start, end, ratio), end]];
  }
  const ratio = hits[0] ?? 1;
  return [[start, pointOnSegment(start, end, ratio)]];
}

function circleSegmentIntersections(
  start: Point,
  end: Point,
  center: Point,
  radius: number
): number[] {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const offsetX = start.x - center.x;
  const offsetY = start.y - center.y;
  const a = deltaX * deltaX + deltaY * deltaY;
  if (a <= 1e-12) return [];
  const b = 2 * (offsetX * deltaX + offsetY * deltaY);
  const c = offsetX * offsetX + offsetY * offsetY - radius * radius;
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return [];
  const root = Math.sqrt(Math.max(0, discriminant));
  const ratios: number[] = [];
  for (const value of [(-b - root) / (2 * a), (-b + root) / (2 * a)]) {
    if (value > 1e-6 && value < 1 - 1e-6) ratios.push(value);
  }
  return ratios.sort((left, right) => left - right);
}

function pointOnSegment(start: Point, end: Point, ratio: number): Point {
  return {
    x: start.x + (end.x - start.x) * ratio,
    y: start.y + (end.y - start.y) * ratio
  };
}

function pointInCircle(point: Point, center: Point, radius: number): boolean {
  return Math.hypot(point.x - center.x, point.y - center.y) <= radius + 1e-9;
}

function stripClosingDuplicate(points: readonly Point[]): Point[] {
  const result = points.map((point) => ({ ...point }));
  const first = result[0];
  const last = result.at(-1);
  if (first && last && result.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) result.pop();
  return result;
}

export function findLineworkStrokeAtPoint(
  strokes: readonly LineworkStroke[],
  point: Point,
  tolerance: number
): LineworkStroke | null {
  let nearest: { stroke: LineworkStroke; distance: number } | null = null;
  for (const stroke of strokes) {
    if (
      point.x < stroke.bounds.x - tolerance ||
      point.y < stroke.bounds.y - tolerance ||
      point.x > stroke.bounds.x + stroke.bounds.width + tolerance ||
      point.y > stroke.bounds.y + stroke.bounds.height + tolerance
    ) continue;
    const segmentCount = stroke.closed ? stroke.points.length : stroke.points.length - 1;
    for (let index = 0; index < segmentCount; index += 1) {
      const start = stroke.points[index];
      const end = stroke.points[(index + 1) % stroke.points.length];
      if (!start || !end) continue;
      const distance = pointToSegmentDistance(point, start, end);
      if (distance > tolerance || distance >= (nearest?.distance ?? Number.POSITIVE_INFINITY)) continue;
      nearest = { stroke, distance };
    }
  }
  return nearest?.stroke ?? null;
}

export function createLineworkFillChanges(
  map: MapDocument,
  point: Point,
  strokes: readonly LineworkStroke[]
): LineworkFillResult {
  if (point.x < 0 || point.x >= map.width || point.y < 0 || point.y >= map.height) {
    return { ok: false, reason: "outside-map" };
  }
  const grid = gridDimensions(map);
  const barriers = createLineworkBarriers(grid.width, grid.height, map.gridSize, strokes);
  if (barriers.count === 0) return { ok: false, reason: "no-linework-boundary" };

  const startX = Math.floor(point.x / map.gridSize);
  const startY = Math.floor(point.y / map.gridSize);
  const start = startY * grid.width + startX;
  const sourceAreaId = map.areaIds[start] ?? -1;
  const visited = new Uint8Array(map.areaIds.length);
  const queue = new Int32Array(map.areaIds.length);
  let head = 0;
  let tail = 1;
  let touchesAreaBoundary = false;
  queue[0] = start;
  visited[start] = 1;

  const add = (candidate: number): void => {
    if (map.areaIds[candidate] !== sourceAreaId) {
      touchesAreaBoundary = true;
      return;
    }
    if (visited[candidate]) return;
    visited[candidate] = 1;
    queue[tail++] = candidate;
  };
  while (head < tail) {
    const current = queue[head++]!;
    const x = current % grid.width;
    const y = Math.floor(current / grid.width);
    if (x > 0 && !barriers.vertical[y * (grid.width + 1) + x]) add(current - 1);
    if (x + 1 < grid.width && !barriers.vertical[y * (grid.width + 1) + x + 1]) add(current + 1);
    if (y > 0 && !barriers.horizontal[y * grid.width + x]) add(current - grid.width);
    if (y + 1 < grid.height && !barriers.horizontal[(y + 1) * grid.width + x]) add(current + grid.width);
  }
  const usedStrokeIds = collectBoundaryStrokeIds(grid.width, barriers, visited, queue, tail);
  if (usedStrokeIds.length === 0) return { ok: false, reason: "no-linework-boundary" };
  const reusesExistingArea = sourceAreaId >= 0 && tail === countAreaCells(map, sourceAreaId);
  if (reusesExistingArea) {
    return {
      ok: true,
      changes: [],
      targetAreaId: sourceAreaId,
      inheritFromAreaId: sourceAreaId,
      reusesExistingArea: true,
      touchesAreaBoundary,
      usedStrokeIds
    };
  }

  const targetAreaId = nextAreaId(map);
  if (targetAreaId > MAX_NATIVE_AREA_ID) return { ok: false, reason: "area-capacity" };
  const changes: RasterChange[] = [];
  for (let offset = 0; offset < tail; offset += 1) {
    const index = queue[offset]!;
    const before = map.areaIds[index] ?? -1;
    if (before !== targetAreaId) changes.push({ index, before, after: targetAreaId });
  }
  return {
    ok: true,
    changes,
    targetAreaId,
    ...(sourceAreaId >= 0 ? { inheritFromAreaId: sourceAreaId } : {}),
    reusesExistingArea: false,
    touchesAreaBoundary,
    usedStrokeIds
  };
}

export function findEnclosedLineworkRegions(
  map: MapDocument,
  strokes: readonly LineworkStroke[],
  sourceAreaId = -1
): EnclosedLineworkRegion[] {
  if (strokes.length === 0) return [];
  const grid = gridDimensions(map);
  const barriers = createLineworkBarriers(grid.width, grid.height, map.gridSize, strokes,
    splitBarrierWorkspace(grid.width, grid.height), true);
  if (barriers.count === 0) return [];

  
  const seeds = new Set<number>();
  const seed = (index: number): void => {
    if (index >= 0 && index < map.areaIds.length && map.areaIds[index] === sourceAreaId) seeds.add(index);
  };
  for (const index of barriers.verticalOwners.keys()) {
    const row = Math.floor(index / (grid.width + 1));
    const column = index % (grid.width + 1);
    seed(row * grid.width + column - 1);
    seed(row * grid.width + column);
  }
  for (const index of barriers.horizontalOwners.keys()) {
    seed(index - grid.width);
    seed(index);
  }
  if (seeds.size === 0) return [];

  const visited = new Uint8Array(map.areaIds.length);
  const queue = new Int32Array(map.areaIds.length);
  const regions: EnclosedLineworkRegion[] = [];
  const addOwners = (target: Set<string>, owners: ReadonlyMap<number, ReadonlySet<string>>, index: number): void => {
    for (const id of owners.get(index) ?? []) target.add(id);
  };

  for (const start of seeds) {
    if (visited[start] || map.areaIds[start] !== sourceAreaId) continue;
    let head = 0;
    let tail = 1;
    let touchesExterior = false;
    const strokeIds = new Set<string>();
    queue[0] = start;
    visited[start] = 1;

    const add = (candidate: number): void => {
      if (candidate < 0 || candidate >= map.areaIds.length) return;
      if (visited[candidate] || map.areaIds[candidate] !== sourceAreaId) return;
      visited[candidate] = 1;
      queue[tail++] = candidate;
    };

    while (head < tail) {
      const current = queue[head++]!;
      const x = current % grid.width;
      const y = Math.floor(current / grid.width);
      if (y === 0 || y + 1 === grid.height || (!map.wrapX && (x === 0 || x + 1 === grid.width))) {
        touchesExterior = true;
      }

      const leftBarrier = y * (grid.width + 1) + x;
      if (x > 0) {
        if (barriers.vertical[leftBarrier]) addOwners(strokeIds, barriers.verticalOwners, leftBarrier);
        else add(current - 1);
      } else if (map.wrapX) {
        add(current + grid.width - 1);
      }

      const rightBarrier = y * (grid.width + 1) + x + 1;
      if (x + 1 < grid.width) {
        if (barriers.vertical[rightBarrier]) addOwners(strokeIds, barriers.verticalOwners, rightBarrier);
        else add(current + 1);
      } else if (map.wrapX) {
        add(current - grid.width + 1);
      }

      const topBarrier = y * grid.width + x;
      if (y > 0) {
        if (barriers.horizontal[topBarrier]) addOwners(strokeIds, barriers.horizontalOwners, topBarrier);
        else add(current - grid.width);
      }

      const bottomBarrier = (y + 1) * grid.width + x;
      if (y + 1 < grid.height) {
        if (barriers.horizontal[bottomBarrier]) addOwners(strokeIds, barriers.horizontalOwners, bottomBarrier);
        else add(current + grid.width);
      }
    }

    if (touchesExterior || strokeIds.size === 0) continue;
    const cells = Array.from(queue.subarray(0, tail));
    const seedIndex = cells[Math.floor(cells.length / 2)]!;
    regions.push({
      cells,
      seed: {
        x: (seedIndex % grid.width + 0.5) * map.gridSize,
        y: (Math.floor(seedIndex / grid.width) + 0.5) * map.gridSize
      },
      strokeIds: [...strokeIds].sort()
    });
  }

  return regions.sort((left, right) => right.cells.length - left.cells.length);
}

export function findBoundaryAtPoint(
  map: MapDocument,
  point: Point,
  tolerance = map.gridSize * 0.65
): BoundaryHit | null {
  const grid = gridDimensions(map);
  if (point.x < 0 || point.y < 0 || point.x > map.width || point.y > map.height) return null;
  const candidates: BoundaryHit[] = [];
  for (const boundary of mapVectorBoundaries(map)) {
    if (boundary.areaA < 0 || boundary.areaB < 0) continue;
    if (
      point.x + tolerance < boundary.bounds.x ||
      point.y + tolerance < boundary.bounds.y ||
      point.x - tolerance > boundary.bounds.x + boundary.bounds.width ||
      point.y - tolerance > boundary.bounds.y + boundary.bounds.height
    ) continue;
    const segmentCount = boundary.closed ? boundary.points.length : boundary.points.length - 1;
    for (let index = 0; index < segmentCount; index += 1) {
      const start = boundary.points[index]!;
      const end = boundary.points[(index + 1) % boundary.points.length]!;
      candidates.push({
        areaA: boundary.areaA,
        areaB: boundary.areaB,
        distance: pointToSegmentDistance(point, start, end),
        segment: { start, end }
      });
    }
  }
  const minCellX = Math.max(0, Math.floor((point.x - tolerance) / map.gridSize) - 1);
  const maxCellX = Math.min(grid.width - 1, Math.floor((point.x + tolerance) / map.gridSize) + 1);
  const minCellY = Math.max(0, Math.floor((point.y - tolerance) / map.gridSize) - 1);
  const maxCellY = Math.min(grid.height - 1, Math.floor((point.y + tolerance) / map.gridSize) + 1);
  for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
    for (let boundaryX = minCellX; boundaryX <= maxCellX + 1; boundaryX += 1) {
      const left = areaAtCell(map, boundaryX - 1, cellY);
      const right = areaAtCell(map, boundaryX, cellY);
      if (left < 0 || right < 0 || left === right) continue;
      const position = boundaryX * map.gridSize;
      const start = { x: position, y: cellY * map.gridSize };
      const end = { x: position, y: (cellY + 1) * map.gridSize };
      candidates.push({ areaA: left, areaB: right, distance: pointToSegmentDistance(point, start, end), segment: { start, end } });
    }
  }
  for (let boundaryY = minCellY; boundaryY <= maxCellY + 1; boundaryY += 1) {
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      const top = areaAtCell(map, cellX, boundaryY - 1);
      const bottom = areaAtCell(map, cellX, boundaryY);
      if (top < 0 || bottom < 0 || top === bottom) continue;
      const position = boundaryY * map.gridSize;
      const start = { x: cellX * map.gridSize, y: position };
      const end = { x: (cellX + 1) * map.gridSize, y: position };
      candidates.push({ areaA: top, areaB: bottom, distance: pointToSegmentDistance(point, start, end), segment: { start, end } });
    }
  }
  const hit = candidates.sort((leftCandidate, rightCandidate) => leftCandidate.distance - rightCandidate.distance)[0];
  return hit && hit.distance <= tolerance ? hit : null;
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

export function countAreaCells(map: MapDocument, areaId: number): number {
  return areaCellCounts(map).get(areaId) ?? 0;
}

export function createAreaSplitChanges(map: MapDocument, points: readonly Point[]): AreaSplitResult {
  const newAreaId = nextAreaId(map);
  if (newAreaId > MAX_NATIVE_AREA_ID) return areaCapacityFailure(map, 1);
  return createAreaSplitChangesWithId(map, normalizeAreaSplitPoints(map, points), newAreaId);
}

function createAreaSplitChangesWithId(
  map: MapDocument,
  points: readonly Point[],
  newAreaId: number
): AreaSplitResult {
  if (points.length < 2) return { ok: false, reason: "stroke-too-short" };
  const sampled = sampleStroke(map, points);
  if (sampled.length === 0) return { ok: false, reason: "outside-area" };
  const sourceAreaId = dominantArea(map, sampled);
  if (sourceAreaId < 0 || !map.areas[sourceAreaId]) return { ok: false, reason: "outside-area" };

  const firstSourceOffset = sampled.findIndex((index) => map.areaIds[index] === sourceAreaId);
  let lastSourceOffset = sampled.length - 1;
  while (lastSourceOffset >= 0 && map.areaIds[sampled[lastSourceOffset]!] !== sourceAreaId) lastSourceOffset -= 1;
  if (firstSourceOffset < 0 || lastSourceOffset < firstSourceOffset) return { ok: false, reason: "outside-area" };
  const sourceCells = sampled.slice(firstSourceOffset, lastSourceOffset + 1);
  if (sourceCells.some((index) => map.areaIds[index] !== sourceAreaId)) {
    return { ok: false, reason: "crosses-multiple-areas" };
  }

  return createAreaSplitForSource(
    map,
    points,
    sourceAreaId,
    newAreaId,
    sourceCells,
    isClosedStroke(map, points)
  );
}

export function createAreaSplitBatchChanges(
  map: MapDocument,
  points: readonly Point[]
): AreaSplitBatchResult {
  points = normalizeAreaSplitPoints(map, points);
  if (points.length < 2) return { ok: false, reason: "stroke-too-short" };
  const closed = isClosedStroke(map, points);
  const workingMap = createBoundaryEditingWorkingMap(map);
  const availableAreaIds = collectAvailableAreaIds(map);
  const firstOverflowAreaId = Math.max(
    MAX_NATIVE_AREA_ID + 1,
    Object.keys(map.areas).reduce((maximum, areaId) => Math.max(maximum, Number(areaId) + 1), 0)
  );
  const changedRange = { start: map.areaIds.length, end: -1 };
  const splits: SuccessfulAreaSplit[] = [];
  const protectedAreaIds = new Set<number>();
  let fallbackReason: SplitFailureReason = "line-does-not-split";

  const nextPlannedAreaId = (): number => availableAreaIds[splits.length]
    ?? firstOverflowAreaId + Math.max(0, splits.length - availableAreaIds.length);
  if (closed) {
    const split = createAreaSplitChangesWithId(workingMap, points, nextPlannedAreaId());
    if (!split.ok && split.reason !== "crosses-multiple-areas") return split;
    if (split.ok) {
      protectedAreaIds.add(split.sourceAreaId);
      splits.push(split);
      applySplitToWorkingMap(workingMap, split, changedRange);
    }
  }
  if (splits.length === 0) {
    const sourceRuns = createOpenAreaStrokeRuns(workingMap, points);
    const runs = intentionalAreaStrokeRuns(map, sourceRuns, closed);
    if (runs.length === 0) return { ok: false, reason: "outside-area" };
    const primaryRun = runs.reduce((best, run) => strokeLength(run.points) > strokeLength(best.points) ? run : best);
    for (const run of runs) protectedAreaIds.add(run.areaId);

    for (const run of runs) {
      const sampled = sampleStroke(workingMap, run.points);
      const sourceAreaId = dominantArea(workingMap, sampled);
      if (sourceAreaId < 0 || !workingMap.areas[sourceAreaId]) continue;
      protectedAreaIds.add(sourceAreaId);
      const sourceCells = sampled.filter((index) => workingMap.areaIds[index] === sourceAreaId);
      const split = createAreaSplitForSource(
        workingMap,
        run.points,
        sourceAreaId,
        nextPlannedAreaId(),
        sourceCells,
        false,
        run === primaryRun || !run.startsAtEndpoint && !run.endsAtEndpoint,
        run === primaryRun
      );
      if (!split.ok) {
        if (split.reason !== "stroke-too-short" && split.reason !== "outside-area") fallbackReason = split.reason;
        continue;
      }
      splits.push(split);
      applySplitToWorkingMap(workingMap, split, changedRange);
    }
  }
  if (splits.length === 0) return { ok: false, reason: fallbackReason };

  const requiredCapacityMerges = splits.filter((split) => split.newAreaId > MAX_NATIVE_AREA_ID).length;
  const capacityMerges = createAreaCapacityMerges(
    map,
    points,
    protectedAreaIds,
    requiredCapacityMerges
  );
  if (capacityMerges.length < requiredCapacityMerges) {
    return {
      ok: false,
      reason: "area-capacity",
      requiredAreaIds: splits.length,
      availableAreaIds: availableAreaIds.length + capacityMerges.length
    };
  }
  let resolvedWorkingMap = workingMap;
  let resolvedSplits = splits;
  let resolvedChangedRange = changedRange;
  if (requiredCapacityMerges > 0) {
    resolvedWorkingMap = createBoundaryEditingWorkingMap(map);
    resolvedChangedRange = { start: map.areaIds.length, end: -1 };
    for (const merge of capacityMerges) {
      applyCapacityMergeToWorkingMap(
        resolvedWorkingMap,
        merge,
        resolvedChangedRange
      );
    }
    let capacityMergeIndex = 0;
    resolvedSplits = splits.map((split) => {
      if (split.newAreaId <= MAX_NATIVE_AREA_ID) return split;
      const resolvedAreaId = capacityMerges[capacityMergeIndex++]!.removedAreaId;
      return {
        ...split,
        newAreaId: resolvedAreaId,
        changes: split.changes.map((change) => ({
          ...change,
          after: change.after === split.newAreaId ? resolvedAreaId : change.after
        }))
      };
    });
    for (const split of resolvedSplits) {
      applySplitToWorkingMap(
        resolvedWorkingMap,
        split,
        resolvedChangedRange
      );
    }
  }
  return {
    ok: true,
    changes: resolvedSplits.length === 1 && capacityMerges.length === 0 ? resolvedSplits[0]!.changes
      : createFinalBatchChanges(map, resolvedWorkingMap, resolvedChangedRange),
    splits: resolvedSplits,
    areaIdsAfter: resolvedWorkingMap.areaIds,
    capacityMerges
  };
}

function createBoundaryEditingWorkingMap(map: MapDocument): MapDocument {
  return {
    ...map,
    areaIds: map.areaIds.slice(),
    areas: { ...map.areas },
    visualLayers: map.visualLayers.map((layer) => layer.kind === "map"
      ? { ...layer, vectorBoundaries: [], vectorAreaShapes: [] }
      : layer)
  };
}

function applySplitToWorkingMap(
  workingMap: MapDocument,
  split: SuccessfulAreaSplit,
  changedRange: { start: number; end: number }
): void {
  const sourceArea = workingMap.areas[split.sourceAreaId];
  const source = sourceArea ? { ...sourceArea } : null;
  for (const change of split.changes) {
    if (change.index < changedRange.start) changedRange.start = change.index;
    if (change.index > changedRange.end) changedRange.end = change.index;
    workingMap.areaIds[change.index] = change.after;
  }
  if (!source) return;
  workingMap.areas[split.newAreaId] = {
    ...source,
    id: split.newAreaId
  };
}

function applyCapacityMergeToWorkingMap(
  workingMap: MapDocument,
  merge: AreaCapacityMerge,
  changedRange: { start: number; end: number }
): void {
  const survivor = workingMap.areas[merge.survivorAreaId];
  const removed = workingMap.areas[merge.removedAreaId];
  for (const change of merge.changes) {
    if (change.index < changedRange.start) changedRange.start = change.index;
    if (change.index > changedRange.end) changedRange.end = change.index;
    workingMap.areaIds[change.index] = change.after;
  }
  if (!survivor || !removed) return;
  workingMap.areas[merge.survivorAreaId] = {
    ...survivor,
    bounds: combineRects(survivor.bounds, removed.bounds)
  };
  delete workingMap.areas[merge.removedAreaId];
}

function createFinalBatchChanges(
  originalMap: MapDocument,
  workingMap: MapDocument,
  changedRange: { start: number; end: number }
): RasterChange[] {
  const changes: RasterChange[] = [];
  for (let index = changedRange.start; index <= changedRange.end; index++) {
    const before = originalMap.areaIds[index]!;
    const after = workingMap.areaIds[index] ?? before;
    if (after !== before) changes.push({ index, before, after });
  }
  return changes;
}

interface AreaStrokeRun {
  areaId: number;
  startsAtEndpoint: boolean;
  endsAtEndpoint: boolean;
  points: Point[];
}

function strokeLength(points: readonly Point[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  return length;
}

function intentionalAreaStrokeRuns(map: MapDocument, runs: AreaStrokeRun[], closed: boolean): AreaStrokeRun[] {
  const candidates = runs.filter((run) => map.areas[run.areaId] && run.points.some(point =>
    Math.hypot(point.x - run.points[0]!.x, point.y - run.points[0]!.y) > map.gridSize * 1e-4));
  if (closed || candidates.length < 2) return candidates;
  const lengths = candidates.map(run => strokeLength(run.points));
  const longest = Math.max(...lengths);
  const through = candidates.some(run => !run.startsAtEndpoint && !run.endsAtEndpoint);
  return candidates.filter((run, index) => {
    
    if ((!run.startsAtEndpoint && !run.endsAtEndpoint) || !through && lengths[index] === longest) return true;
    const endpoint = run.startsAtEndpoint ? run.points[0]! : run.points.at(-1)!;
    const boundaryPoint = snapPointToAreaBoundary(map, endpoint, run.areaId);
    if (!through && boundaryPoint && samePoint(endpoint, boundaryPoint)) return true;
    const bounds = map.areas[run.areaId]!.bounds;
    const tolerance = Math.max(map.gridSize * 3,
      Math.min(longest * 0.15, Math.hypot(bounds.width, bounds.height) * 0.2));
    return lengths[index]! > tolerance;
  });
}

function createOpenAreaStrokeRuns(map: MapDocument, points: readonly Point[]): AreaStrokeRun[] {
  const dense = densifyStroke(points, map.gridSize * 0.25);
  if (dense.length < 2) return [];
  const runs: AreaStrokeRun[] = [];
  let areaId = areaAtPoint(map, dense[0]!);
  let runPoints = areaId >= 0 ? [{ ...dense[0]! }] : [];
  let startsAtEndpoint = true;
  for (let index = 1; index < dense.length; index += 1) {
    const previous = dense[index - 1]!;
    const point = dense[index]!;
    const nextAreaId = areaAtPoint(map, point);
    if (nextAreaId === areaId) {
      if (areaId >= 0) appendDistinctPoint(runPoints, point);
      continue;
    }

    const transitionAreaId = areaId >= 0 ? areaId : nextAreaId;
    const transition = transitionAreaId >= 0
      ? findAreaTransition(map, previous, point, transitionAreaId)
      : { x: (previous.x + point.x) / 2, y: (previous.y + point.y) / 2 };
    if (areaId >= 0) {
      appendDistinctPoint(runPoints, transition);
      if (runPoints.length >= 2) runs.push({ areaId, startsAtEndpoint, endsAtEndpoint: false, points: runPoints });
    }
    areaId = nextAreaId;
    startsAtEndpoint = false;
    runPoints = areaId >= 0 ? [{ ...transition }, { ...point }] : [];
  }
  if (areaId >= 0 && runPoints.length >= 2) runs.push({ areaId, startsAtEndpoint, endsAtEndpoint: true, points: runPoints });
  return runs;
}

function appendDistinctPoint(points: Point[], point: Point): void {
  const previous = points.at(-1);
  if (!previous || previous.x !== point.x || previous.y !== point.y) points.push({ ...point });
}

function createAreaSplitForSource(
  map: MapDocument,
  points: readonly Point[],
  sourceAreaId: number,
  newAreaId: number,
  sourceCells: readonly number[],
  closed: boolean,
  allowCompletion = true,
  allowAdjustment = allowCompletion
): AreaSplitResult {
  if (!allowCompletion && !closed) {
    const endpoints = [points[0], points.at(-1)];
    if (endpoints.some(point => {
      if (!point) return true;
      const snapped = snapPointToAreaBoundary(map, point, sourceAreaId);
      return !snapped || !samePoint(snapped, point);
    })) return { ok: false, reason: 'open-line-must-touch-boundary' };
  }
  const direct = tryAreaSplitForSource(map, points, sourceAreaId, newAreaId, sourceCells, closed);
  if (direct.ok || direct.reason === "outside-area") return direct;
  
  
  if (!allowCompletion) return direct;
  if (allowAdjustment && !closed) {
    const first = points[0]!, last = points.at(-1)!;
    const dx = last.x - first.x, dy = last.y - first.y, length = Math.hypot(dx, dy);
    if (length > map.gridSize) {
      const bounds = map.areas[sourceAreaId]!.bounds;
      const nx = -dy / length, ny = dx / length;
      const inward = Math.sign((bounds.x + bounds.width / 2 - (first.x + last.x) / 2) * nx
        + (bounds.y + bounds.height / 2 - (first.y + last.y) / 2) * ny) || 1;
      
      
      for (const step of [inward, inward * 2, -inward, -inward * 2]) {
        const candidate = points.map(point => ({ x: point.x + nx * map.gridSize * step, y: point.y + ny * map.gridSize * step }));
        const adjusted = tryAreaSplitForSource(map, candidate, sourceAreaId, newAreaId, sourceCells, false);
        if (adjusted.ok) return adjusted;
      }
    }
  }
  if (direct.reason === 'area-too-small') return direct;
  let pathLength = 0;
  for (let i = 1; i < points.length; i++) pathLength += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  if (pathLength < map.gridSize * 3) return direct;
  if (!closed && shouldAutoCloseSplitStroke(points, map.gridSize)) {
    const enclosed = tryAreaSplitForSource(map, points, sourceAreaId, newAreaId, sourceCells, true);
    if (enclosed.ok) return enclosed;
  }
  
  const detached = completeAreaSplitCells(map, sourceAreaId, points);
  if (detached.length === 0) return { ok: false, reason: "area-too-small" };
  return {
    ok: true,
    changes: detached.map((index) => ({ index, before: sourceAreaId, after: newAreaId })),
    sourceAreaId,
    newAreaId,
    closed: false,
    points: points.map((point) => ({ ...point })),
    rasterTopology: true
  };
}

function tryAreaSplitForSource(
  map: MapDocument,
  points: readonly Point[],
  sourceAreaId: number,
  newAreaId: number,
  sourceCells: readonly number[],
  closed: boolean
): AreaSplitResult {
  if (!map.areas[sourceAreaId]) return { ok: false, reason: "outside-area" };
  if (sourceCells.length === 0) return { ok: false, reason: "outside-area" };

  const sourceStroke = createLineworkStroke(
    map,
    simplifyLineworkPoints(points, map.gridSize * 0.25),
    "area-split-source",
    0
  );
  if (!sourceStroke) return { ok: false, reason: "stroke-too-short" };
  const openPaths = closed ? null : createOpenStrokePaths(map, points, sourceAreaId);
  if (!closed && !openPaths) {
    return { ok: false, reason: "open-line-must-touch-boundary" };
  }
  const displayStroke = closed
    ? sourceStroke
    : createLineworkStroke(map, openPaths!.points, "area-split-display", 0);
  if (!displayStroke) return { ok: false, reason: "stroke-too-short" };
  const barrierPoints = closed ? sourceStroke.points : openPaths!.boundaryPoints;
  const barrierStroke = createLineworkStroke(map, barrierPoints, "area-split-barrier", 0);
  if (!barrierStroke) return { ok: false, reason: "stroke-too-short" };
  const grid = gridDimensions(map);
  const workspace = splitBarrierWorkspace(grid.width, grid.height);
  const barriers = createLineworkBarriers(grid.width, grid.height, map.gridSize, [{ ...barrierStroke, closed }], workspace);
  const detached = collectDetachedAreaCells(map, sourceAreaId, barriers, workspace);
  if (detached === 'area-too-small') return { ok: false, reason: 'area-too-small' };
  const changes: RasterChange[] = new Array(detached.length);
  for (let i = 0; i < detached.length; i++) changes[i] = { index: detached[i]!, before: sourceAreaId, after: newAreaId };
  return changes.length
    ? {
        ok: true,
        changes,
        sourceAreaId,
        newAreaId,
        closed,
        points: displayStroke.points.map((point) => ({ ...point })),
        boundaryPoints: barrierStroke.points.map((point) => ({ ...point }))
      }
    : { ok: false, reason: "line-does-not-split" };
}

function isClosedStroke(map: Pick<MapDocument, "gridSize">, points: readonly Point[]): boolean {
  if (points.length < 3) return false;
  const firstPoint = points[0];
  const lastPoint = points.at(-1);
  if (!firstPoint || !lastPoint
    || Math.hypot(lastPoint.x - firstPoint.x, lastPoint.y - firstPoint.y) > map.gridSize * 1.5) return false;
  const second = points.find((point) => !samePoint(firstPoint, point));
  if (!second) return false;
  
  const deltaX = second.x - firstPoint.x;
  const deltaY = second.y - firstPoint.y;
  const tolerance = Math.hypot(deltaX, deltaY) * 1e-6;
  return points.some((point) => Math.abs(deltaX * (point.y - firstPoint.y)
    - deltaY * (point.x - firstPoint.x)) > tolerance);
}

export function simplifyLineworkPoints(points: readonly Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points.map((point) => ({ ...point }));
  const threshold = Math.max(0, tolerance) ** 2;
  const retained = new Uint8Array(points.length);
  retained[0] = 1;
  retained[points.length - 1] = 1;
  const ranges: number[] = [0, points.length - 1];
  while (ranges.length > 0) {
    const endIndex = ranges.pop()!;
    const startIndex = ranges.pop()!;
    const start = points[startIndex]!;
    const end = points[endIndex]!;
    let selectedIndex = -1;
    let maximumDistance = threshold;
    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const distance = pointSegmentDistanceSquared(points[index]!, start, end);
      if (distance <= maximumDistance) continue;
      maximumDistance = distance;
      selectedIndex = index;
    }
    if (selectedIndex < 0) continue;
    retained[selectedIndex] = 1;
    ranges.push(startIndex, selectedIndex, selectedIndex, endIndex);
  }
  return points.flatMap((point, index) => retained[index] ? [{ ...point }] : []);
}

function pointSegmentDistanceSquared(point: Point, start: Point, end: Point): number {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const ratio = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared));
  const offsetX = point.x - start.x - deltaX * ratio;
  const offsetY = point.y - start.y - deltaY * ratio;
  return offsetX * offsetX + offsetY * offsetY;
}

interface OpenStrokePaths {
  points: Point[];
  boundaryPoints: Point[];
}

function createOpenStrokePaths(map: MapDocument, points: readonly Point[], areaId: number): OpenStrokePaths | null {
  const dense = densifyStroke(points, map.gridSize * 0.25);
  const firstInside = dense.findIndex((point) => areaAtPoint(map, point) === areaId);
  let lastInside = dense.length - 1;
  while (lastInside >= 0 && areaAtPoint(map, dense[lastInside]!) !== areaId) lastInside -= 1;
  if (firstInside < 0 || lastInside < firstInside) return null;
  const result = dense.slice(firstInside, lastInside + 1).map((point) => ({ ...point }));
  if (firstInside > 0) {
    result[0] = findAreaTransition(map, dense[firstInside - 1]!, dense[firstInside]!, areaId);
  }
  if (lastInside + 1 < dense.length) {
    result[result.length - 1] = findAreaTransition(map, dense[lastInside]!, dense[lastInside + 1]!, areaId);
  }
  const displayPoints = simplifyLineworkPoints(result, map.gridSize * 0.25);
  const boundaryPoints = displayPoints.map((point) => ({ ...point }));
  const startConnection = connectOpenStrokeEndpoint(map, boundaryPoints, areaId, true);
  if (!startConnection) return null;
  if (!samePoint(startConnection, boundaryPoints[0]!)) boundaryPoints.unshift(startConnection);
  const endConnection = connectOpenStrokeEndpoint(map, boundaryPoints, areaId, false);
  if (!endConnection) return null;
  if (!samePoint(endConnection, boundaryPoints.at(-1)!)) boundaryPoints.push(endConnection);
  return { points: displayPoints, boundaryPoints };
}

function connectOpenStrokeEndpoint(
  map: MapDocument,
  points: readonly Point[],
  areaId: number,
  atStart: boolean
): Point | null {
  const endpoint = atStart ? points[0] : points.at(-1);
  if (!endpoint) return null;
  const snapped = snapPointToAreaBoundary(map, endpoint, areaId);
  
  
  if (snapped) return snapped;

  const adjacent = adjacentDistinctPoint(points, atStart);
  if (adjacent) {
    const extended = traceStrokeToAreaBoundary(map, endpoint, {
      x: endpoint.x - adjacent.x,
      y: endpoint.y - adjacent.y
    }, areaId);
    if (extended) return extended;
  }
  return snapped ?? nearestAreaBoundaryPoint(map, endpoint, areaId);
}

function normalizeAreaSplitPoints(map: MapDocument, points: readonly Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    appendDistinctPoint(result, {
      x: Math.max(0, Math.min(map.width, point.x)),
      y: Math.max(0, Math.min(map.height, point.y))
    });
  }
  if (result.length === 1) {
    const point = result[0]!;
    point.x = Math.min(map.width - 1e-4, point.x);
    point.y = Math.min(map.height - 1e-4, point.y);
    result.push({ x: point.x + (point.x < map.width / 2 ? 1 : -1) * map.gridSize * 0.125, y: point.y });
  }
  return result;
}

function adjacentDistinctPoint(points: readonly Point[], atStart: boolean): Point | null {
  const endpoint = atStart ? points[0] : points.at(-1);
  if (!endpoint) return null;
  for (
    let index = atStart ? 1 : points.length - 2;
    atStart ? index < points.length : index >= 0;
    index += atStart ? 1 : -1
  ) {
    const candidate = points[index]!;
    if (!samePoint(endpoint, candidate)) return candidate;
  }
  return null;
}

function traceStrokeToAreaBoundary(
  map: MapDocument,
  origin: Point,
  direction: Point,
  areaId: number
): Point | null {
  const magnitude = Math.hypot(direction.x, direction.y);
  if (magnitude <= 1e-6) return null;
  const unit = { x: direction.x / magnitude, y: direction.y / magnitude };
  const step = Math.max(1, map.gridSize * 0.5);
  const maximumDistance = Math.hypot(map.width, map.height) + map.gridSize * 2;
  let inside = { ...origin };
  for (let distance = step; distance <= maximumDistance; distance += step) {
    const candidate = {
      x: origin.x + unit.x * distance,
      y: origin.y + unit.y * distance
    };
    const outsideFrame = candidate.x < 0 || candidate.x > map.width || candidate.y < 0 || candidate.y > map.height;
    if (outsideFrame || areaAtPoint(map, candidate) !== areaId) {
      const transition = findAreaTransition(map, inside, candidate, areaId);
      return {
        x: Math.max(0, Math.min(map.width, transition.x)),
        y: Math.max(0, Math.min(map.height, transition.y))
      };
    }
    inside = candidate;
  }
  return null;
}

function densifyStroke(points: readonly Point[], maximumDistance: number): Point[] {
  if (points.length === 0) return [];
  const result: Point[] = [{ ...points[0]! }];
  
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]!;
    const end = points[index]!;
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const steps = Math.max(1, Math.ceil(distance / maximumDistance));
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps;
      result.push({ x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio });
    }
  }
  return result;
}

function findAreaTransition(map: MapDocument, start: Point, end: Point, areaId: number): Point {
  let left = { ...start };
  let right = { ...end };
  const leftInside = areaAtPoint(map, left) === areaId;
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const middle = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
    if ((areaAtPoint(map, middle) === areaId) === leftInside) left = middle;
    else right = middle;
  }
  return normalizeBoundaryPoint(map, { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 });
}

function normalizeBoundaryPoint(map: MapDocument, point: Point): Point {
  const epsilon = Math.max(1e-6, map.gridSize * 1e-6);
  const normalize = (value: number, maximum: number): number => {
    if (Math.abs(value) <= epsilon) return 0;
    if (Math.abs(value - maximum) <= epsilon) return maximum;
    const gridValue = Math.round(value / map.gridSize) * map.gridSize;
    return Math.abs(value - gridValue) <= epsilon ? gridValue : value;
  };
  return {
    x: normalize(point.x, map.width),
    y: normalize(point.y, map.height)
  };
}

function snapPointToAreaBoundary(map: MapDocument, point: Point, areaId: number): Point | null {
  const maximumDistance = Math.max(2, map.gridSize * OPEN_STROKE_BOUNDARY_SNAP_GRID_DISTANCE);
  const radius = Math.ceil(maximumDistance / map.gridSize) + 1;
  const centerX = Math.floor(point.x / map.gridSize);
  const centerY = Math.floor(point.y / map.gridSize);
  return nearestAreaBoundaryPoint(map, point, areaId, {
    minX: centerX - radius,
    maxX: centerX + radius,
    minY: centerY - radius,
    maxY: centerY + radius,
    maximumDistance
  });
}

function nearestAreaBoundaryPoint(
  map: MapDocument,
  point: Point,
  areaId: number,
  search?: { minX: number; maxX: number; minY: number; maxY: number; maximumDistance: number }
): Point | null {
  const grid = gridDimensions(map);
  const area = map.areas[areaId];
  if (!area) return null;
  const minX = search?.minX ?? (map.wrapX ? 0 : Math.floor(area.bounds.x / map.gridSize) - 1);
  const maxX = search?.maxX ?? (map.wrapX ? grid.width - 1 : Math.ceil((area.bounds.x + area.bounds.width) / map.gridSize) + 1);
  const minY = search?.minY ?? Math.floor(area.bounds.y / map.gridSize) - 1;
  const maxY = search?.maxY ?? Math.ceil((area.bounds.y + area.bounds.height) / map.gridSize) + 1;
  const maximumDistanceSquared = search ? search.maximumDistance ** 2 : Number.POSITIVE_INFINITY;
  let closest: Point | null = null;
  let closestDistance = maximumDistanceSquared + 1e-6;
  const consider = (candidate: Point): void => {
    const distance = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2;
    if (distance > closestDistance) return;
    closest = candidate;
    closestDistance = distance;
  };

  for (let y = minY; y <= maxY; y += 1) {
    if (y < 0 || y >= grid.height) continue;
    for (let rawX = minX; rawX <= maxX; rawX += 1) {
      if (!map.wrapX && (rawX < 0 || rawX >= grid.width)) continue;
      const x = map.wrapX ? (rawX + grid.width) % grid.width : rawX;
      if (areaAtCell(map, x, y) !== areaId) continue;
      const left = x * map.gridSize;
      const top = y * map.gridSize;
      const right = left + map.gridSize;
      const bottom = top + map.gridSize;
      const projectedY = Math.max(top, Math.min(bottom, point.y));
      const projectedX = Math.max(left, Math.min(right, point.x));
      if (areaAtCell(map, x - 1, y) !== areaId) consider({ x: left, y: projectedY });
      if (areaAtCell(map, x + 1, y) !== areaId) consider({ x: right, y: projectedY });
      if (areaAtCell(map, x, y - 1) !== areaId) consider({ x: projectedX, y: top });
      if (areaAtCell(map, x, y + 1) !== areaId) consider({ x: projectedX, y: bottom });
    }
  }
  return closest;
}

function samePoint(left: Point, right: Point): boolean {
  return Math.hypot(left.x - right.x, left.y - right.y) <= 1e-6;
}

function sampleStroke(map: MapDocument, points: readonly Point[]): number[] {
  const indexes: number[] = [];
  const seen = new Set<number>();
  const append = (point: Point): void => {
    const x = Math.floor(point.x / map.gridSize);
    const y = Math.floor(point.y / map.gridSize);
    const index = cellIndex(map, x, y);
    if (index < 0 || seen.has(index)) return;
    seen.add(index);
    indexes.push(index);
  };
  append(points[0]!);
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]!;
    const end = points[index]!;
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const steps = Math.max(1, Math.ceil(distance / (map.gridSize * 0.35)));
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps;
      append({ x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio });
    }
  }
  return indexes;
}

function dominantArea(map: MapDocument, indexes: readonly number[]): number {
  const counts = new Map<number, number>();
  for (const index of indexes) {
    const id = map.areaIds[index] ?? -1;
    if (id >= 0) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0]?.[0] ?? -1;
}

function collectDetachedAreaCells(
  map: MapDocument,
  areaId: number,
  barriers: LineworkBarriers,
  workspace: SplitBarrierWorkspace
): Uint32Array | [] | 'area-too-small' {
  const grid = gridDimensions(map);
  const bounds = map.areas[areaId]?.bounds;
  if (!bounds) return [];
  const minX = Math.floor(bounds.x / map.gridSize);
  const minY = Math.max(0, Math.floor(bounds.y / map.gridSize));
  const columnCount = Math.min(grid.width, Math.ceil(bounds.width / map.gridSize));
  const maxX = minX + columnCount - 1;
  const maxY = Math.min(grid.height - 1, Math.ceil((bounds.y + bounds.height) / map.gridSize) - 1);
  const contiguous = minX === 0 && columnCount === grid.width;
  const localIndex = (cell: number): number => {
    if (contiguous) return cell - minY * grid.width;
    const row = Math.floor(cell / grid.width) - minY;
    const offset = cell % grid.width - minX;
    const column = offset < 0 ? offset + grid.width : offset;
    return row * columnCount + column;
  };
  const { labels: componentByCell, queue } = areaSplitWorkspace(columnCount * (maxY - minY + 1));
  const componentSizes: number[] = [0];
  let runEnds = new Int32Array(Math.min(queue.length, 1024));
  let tail = 0, componentSize = 0;
  const addRun = (candidate: number, componentId: number): void => {
    if (candidate < 0 || map.areaIds[candidate] !== areaId) return;
    const local = localIndex(candidate);
    if (componentByCell[local]) return;
    const y = Math.floor(candidate / grid.width), row = y * grid.width;
    let left = candidate % grid.width, right = left;
    while (left > 0 && !barriers.vertical[y * (grid.width + 1) + left]
      && map.areaIds[row + left - 1] === areaId && !componentByCell[localIndex(row + left - 1)]) left--;
    while (right + 1 < grid.width && !barriers.vertical[y * (grid.width + 1) + right + 1]
      && map.areaIds[row + right + 1] === areaId && !componentByCell[localIndex(row + right + 1)]) right++;
    for (let x = left; x <= right; x++) componentByCell[localIndex(row + x)] = componentId;
    if (tail === runEnds.length) {
      const expanded = new Int32Array(Math.min(queue.length, Math.max(1, runEnds.length * 2)));
      expanded.set(runEnds); runEnds = expanded;
    }
    queue[tail] = row + left; runEnds[tail++] = right;
    componentSize += right - left + 1;
  };
  for (let startY = minY; startY <= maxY; startY += 1) {
    for (let startX = minX; startX <= maxX; startX += 1) {
      const start = startX >= 0 && startX < grid.width ? startY * grid.width + startX : cellIndex(map, startX, startY);
      if (start < 0 || map.areaIds[start] !== areaId || componentByCell[localIndex(start)]) continue;
      const componentId = componentSizes.length;
      let head = 0;
      tail = componentSize = 0;
      addRun(start, componentId);
      while (head < tail) {
        const current = queue[head]!, right = runEnds[head++]!;
        const left = current % grid.width;
        const y = Math.floor(current / grid.width);
        const row = y * grid.width;
        if (left === 0 && map.wrapX) addRun(row + grid.width - 1, componentId);
        if (right + 1 === grid.width && map.wrapX) addRun(row, componentId);
        for (let x = left; x <= right; x++) {
          if (y > 0 && !barriers.horizontal[row + x]) addRun(row + x - grid.width, componentId);
          if (y + 1 < grid.height && !barriers.horizontal[row + grid.width + x]) addRun(row + x + grid.width, componentId);
        }
      }
      componentSizes.push(componentSize);
    }
  }
  if (componentSizes.length < 3) return [];
  const parents = componentSizes.map((_, index) => index);
  const contacts = new Map<number, Map<number, number>>();
  const root = (component: number): number => {
    while (parents[component] !== component) {
      parents[component] = parents[parents[component]!]!;
      component = parents[component]!;
    }
    return component;
  };
  const connect = (cell: number, neighbor: number): void => {
    if (cell < 0 || neighbor < 0 || map.areaIds[cell] !== areaId || map.areaIds[neighbor] !== areaId) return;
    const a = componentByCell[localIndex(cell)]!, b = componentByCell[localIndex(neighbor)]!;
    if (a !== b) for (const [from, to] of [[a, b], [b, a]] as const) {
      const row = contacts.get(from) ?? new Map<number, number>();
      row.set(to, (row.get(to) ?? 0) + 1); contacts.set(from, row);
    }
    const left = root(a);
    const right = root(b);
    if (left !== right) parents[right] = left;
  };
  
  for (const index of workspace.verticalTouched) {
    const y = Math.floor(index / (grid.width + 1));
    const x = index % (grid.width + 1);
    connect(y * grid.width + x - 1, y * grid.width + x);
  }
  for (const index of workspace.horizontalTouched) {
    connect(index - grid.width, index);
  }
  const cellsByRoot = new Map<number, number>();
  for (let component = 1; component < componentSizes.length; component += 1) {
    const group = root(component);
    cellsByRoot.set(group, (cellsByRoot.get(group) ?? 0) + componentSizes[component]!);
  }
  
  
  
  const merged = componentSizes.map((_, id) => id), sizes = [...componentSizes];
  const mergedRoot = (id: number): number => {
    while (merged[id] !== id) { merged[id] = merged[merged[id]!]!; id = merged[id]!; }
    return id;
  };
  for (const id of [...contacts.keys()].sort((a, b) => sizes[a]! - sizes[b]! || a - b)) {
    if (mergedRoot(id) !== id || sizes[id]! >= minimumSplitAreaCells(cellsByRoot.get(root(id))!)) continue;
    const neighbors = contacts.get(id)!;
    const target = [...neighbors].sort((a, b) => b[1] - a[1] || sizes[b[0]]! - sizes[a[0]]! || a[0] - b[0])[0]?.[0];
    if (target === undefined) continue;
    merged[id] = target; sizes[target]! += sizes[id]!; sizes[id] = 0;
    const targetNeighbors = contacts.get(target)!;
    targetNeighbors.delete(id);
    for (const [neighbor, count] of neighbors) {
      if (neighbor === target) continue;
      const row = contacts.get(neighbor)!;
      row.delete(id); row.set(target, (row.get(target) ?? 0) + count);
      targetNeighbors.set(neighbor, (targetNeighbors.get(neighbor) ?? 0) + count);
    }
    contacts.delete(id);
  }
  const largestByRoot = new Map<number, number>();
  for (let id = 1; id < sizes.length; id++) {
    if (!sizes[id]) continue;
    const group = root(id), largest = largestByRoot.get(group);
    if (largest === undefined || sizes[id]! > sizes[largest]!) largestByRoot.set(group, id);
  }
  const retained = new Set(largestByRoot.values());
  const detached = new Uint32Array(sizes.reduce((sum, size, id) => sum + (retained.has(id) ? 0 : size), 0));
  if (!detached.length) return 'area-too-small';
  let detachedCount = 0;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const index = x >= 0 && x < grid.width ? y * grid.width + x : cellIndex(map, x, y);
      if (index < 0) continue;
      const componentId = componentByCell[localIndex(index)] ?? 0;
      if (componentId > 0 && !retained.has(mergedRoot(componentId))) detached[detachedCount++] = index;
    }
  }
  return detached;
}

function combineRects(left: Rect, right: Rect): Rect {
  const x = Math.min(left.x, right.x);
  const y = Math.min(left.y, right.y);
  const rightEdge = Math.max(left.x + left.width, right.x + right.width);
  const bottomEdge = Math.max(left.y + left.height, right.y + right.height);
  return { x, y, width: rightEdge - x, height: bottomEdge - y };
}

function collectAvailableAreaIds(map: MapDocument): number[] {
  const usedAreaIds = new Set(
    Object.keys(map.areas)
      .map(Number)
      .filter((areaId) => Number.isInteger(areaId) && areaId >= 0 && areaId <= MAX_NATIVE_AREA_ID)
  );
  const available: number[] = [];
  for (let areaId = 0; areaId <= MAX_NATIVE_AREA_ID; areaId += 1) {
    if (!usedAreaIds.has(areaId)) available.push(areaId);
  }
  return available;
}

function nextAreaId(map: MapDocument, reservedIds: ReadonlySet<number> = new Set()): number {
  const ids = new Set(Object.keys(map.areas).map(Number));
  for (let id = 0; id <= MAX_NATIVE_AREA_ID; id += 1) {
    if (!ids.has(id) && !reservedIds.has(id)) return id;
  }
  return MAX_NATIVE_AREA_ID + 1;
}

function areaCapacityFailure(map: MapDocument, requiredAreaIds: number): AreaSplitFailure {
  return {
    ok: false,
    reason: "area-capacity",
    requiredAreaIds,
    availableAreaIds: availableAreaIdCount(map)
  };
}

function availableAreaIdCount(map: MapDocument): number {
  const usedAreaIds = new Set(
    Object.keys(map.areas)
      .map(Number)
      .filter((areaId) => Number.isInteger(areaId) && areaId >= 0 && areaId <= MAX_NATIVE_AREA_ID)
  );
  return MAX_NATIVE_AREA_ID + 1 - usedAreaIds.size;
}

interface LineworkBarriers {
  vertical: Uint8Array;
  horizontal: Uint8Array;
  verticalOwners: Map<number, Set<string>>;
  horizontalOwners: Map<number, Set<string>>;
  count: number;
}

interface SplitBarrierWorkspace {
  width: number;
  height: number;
  vertical: Uint8Array;
  horizontal: Uint8Array;
  verticalTouched: number[];
  horizontalTouched: number[];
}

let cachedSplitBarriers: SplitBarrierWorkspace | undefined;

function splitBarrierWorkspace(width: number, height: number): SplitBarrierWorkspace {
  if (!cachedSplitBarriers || cachedSplitBarriers.width !== width || cachedSplitBarriers.height !== height) {
    cachedSplitBarriers = {
      width, height,
      vertical: new Uint8Array((width + 1) * height),
      horizontal: new Uint8Array(width * (height + 1)),
      verticalTouched: [], horizontalTouched: []
    };
  }
  const workspace = cachedSplitBarriers;
  for (const index of workspace.verticalTouched) workspace.vertical[index] = 0;
  for (const index of workspace.horizontalTouched) workspace.horizontal[index] = 0;
  workspace.verticalTouched.length = 0;
  workspace.horizontalTouched.length = 0;
  return workspace;
}

function createLineworkBarriers(
  width: number,
  height: number,
  gridSize: number,
  strokes: readonly LineworkStroke[],
  workspace?: SplitBarrierWorkspace,
  trackOwners = workspace === undefined
): LineworkBarriers {
  const vertical = workspace?.vertical ?? new Uint8Array((width + 1) * height);
  const horizontal = workspace?.horizontal ?? new Uint8Array(width * (height + 1));
  const verticalOwners = new Map<number, Set<string>>();
  const horizontalOwners = new Map<number, Set<string>>();
  let count = 0;
  const markVertical = (row: number, edge: number, strokeId: string): void => {
    if (row < 0 || row >= height || edge <= 0 || edge >= width) return;
    const index = row * (width + 1) + edge;
    if (!vertical[index]) {
      vertical[index] = 1;
      workspace?.verticalTouched.push(index);
      count += 1;
    }
    if (trackOwners) addBarrierOwner(verticalOwners, index, strokeId);
  };
  const markHorizontal = (edge: number, column: number, strokeId: string): void => {
    if (column < 0 || column >= width || edge <= 0 || edge >= height) return;
    const index = edge * width + column;
    if (!horizontal[index]) {
      horizontal[index] = 1;
      workspace?.horizontalTouched.push(index);
      count += 1;
    }
    if (trackOwners) addBarrierOwner(horizontalOwners, index, strokeId);
  };
  const markSegment = (start: Point, end: Point, strokeId: string): void => {
    const startX = Math.max(0, Math.min(width, Math.round(start.x / gridSize)));
    const startY = Math.max(0, Math.min(height, Math.round(start.y / gridSize)));
    const endX = Math.max(0, Math.min(width, Math.round(end.x / gridSize)));
    const endY = Math.max(0, Math.min(height, Math.round(end.y / gridSize)));
    const stepX = Math.sign(endX - startX);
    const stepY = Math.sign(endY - startY);
    const distanceX = Math.abs(endX - startX);
    const distanceY = Math.abs(endY - startY);
    let x = startX;
    let y = startY;
    let movedX = 0;
    let movedY = 0;

    while (movedX < distanceX || movedY < distanceY) {
      const moveHorizontally = movedY >= distanceY || (
        movedX < distanceX && (1 + 2 * movedX) * distanceY <= (1 + 2 * movedY) * distanceX
      );
      if (moveHorizontally) {
        const nextX = x + stepX;
        markHorizontal(y, Math.min(x, nextX), strokeId);
        x = nextX;
        movedX += 1;
      } else {
        const nextY = y + stepY;
        markVertical(Math.min(y, nextY), x, strokeId);
        y = nextY;
        movedY += 1;
      }
    }
  };

  for (const stroke of strokes) {
    for (let index = 1; index < stroke.points.length; index += 1) {
      markSegment(stroke.points[index - 1]!, stroke.points[index]!, stroke.id);
    }
    if (stroke.closed && stroke.points.length > 2) markSegment(stroke.points.at(-1)!, stroke.points[0]!, stroke.id);
  }
  return { vertical, horizontal, verticalOwners, horizontalOwners, count };
}

function addBarrierOwner(owners: Map<number, Set<string>>, index: number, strokeId: string): void {
  const edgeOwners = owners.get(index) ?? new Set<string>();
  edgeOwners.add(strokeId);
  owners.set(index, edgeOwners);
}

function collectBoundaryStrokeIds(
  width: number,
  barriers: LineworkBarriers,
  visited: Uint8Array,
  cells: Int32Array,
  cellCount: number
): string[] {
  const result = new Set<string>();
  const collect = (owners: ReadonlyMap<number, ReadonlySet<string>>, index: number): void => {
    for (const id of owners.get(index) ?? []) result.add(id);
  };
  for (let offset = 0; offset < cellCount; offset += 1) {
    const current = cells[offset]!;
    const x = current % width;
    const y = Math.floor(current / width);
    if (x > 0 && !visited[current - 1]) collect(barriers.verticalOwners, y * (width + 1) + x);
    if (x + 1 < width && !visited[current + 1]) collect(barriers.verticalOwners, y * (width + 1) + x + 1);
    if (y > 0 && !visited[current - width]) collect(barriers.horizontalOwners, y * width + x);
    if (current + width < visited.length && !visited[current + width]) {
      collect(barriers.horizontalOwners, (y + 1) * width + x);
    }
  }
  return [...result].sort();
}
