import {
  areaVisualTerrain,
  coalesceMapVectorBoundaries,
  mapVectorBoundaries,
  mapContentLayer,
  SOURCE_COAST_COMPATIBILITY_VERSION,
  type MapDocument,
  type MapVectorBoundary,
  type Point,
  type Rect
} from "@wc2/domain";
import {
  BOUNDARY_INSTANCE_STRIDE,
  BOUNDARY_ENDPOINT_START,
  BOUNDARY_ENDPOINT_END,
  BOUNDARY_PATH_START,
  BOUNDARY_PATH_END,
  createSmoothedCoastlinePolylines,
  createSmoothedCoastlinePolylinesInBounds,
  createSmoothedBoundaryPolylines,
  createTerrainCoastlinePolylines,
  createMissingSourceBoundaries,
  hasSourceContourTopology,
  hasCompleteVectorCoastline,
  mapVectorBoundaryKind,
  snapInternalBoundaryEndpointsToCoastline,
  visitInternalMapBoundaries,
  vectorBoundaryJunctions,
  type ExactInternalBoundaryCoverage,
  type BoundarySegment
} from "@wc2/render-primitives";
import type { BoundaryDistanceFields } from "./boundary-distance-field";
import type { BoundarySpatialIndex } from "./boundary-geometry-batches";
import { joinRasterBoundaryEndpoints } from "./boundary-junctions";

export {
  BOUNDARY_INSTANCE_STRIDE,
  BOUNDARY_ENDPOINT_START,
  BOUNDARY_ENDPOINT_END,
  BOUNDARY_PATH_START,
  BOUNDARY_PATH_END
} from "@wc2/render-primitives";

export interface BoundaryInstanceGeometry {
  coast: Float32Array;
  land: Float32Array;
  sea: Float32Array;
  coastline?: readonly BoundaryPolyline[] | undefined;
  spatial?: Record<"coast" | "land" | "sea", BoundarySpatialIndex>;
}

export interface PreparedBoundaryGeometry {
  mapUid: string;
  revision: number;
  terrainRevision?: number;
  fullBuild?: boolean;
  geometry: BoundaryInstanceGeometry;
  terrainCoast?: Float32Array | null;
  terrainCoastline?: readonly BoundaryPolyline[];
  areaFillLoops?: ReadonlyMap<number, import('@wc2/render-primitives').AreaBoundaryLoop[]>;
  fields: BoundaryDistanceFields | null;
}

type BoundaryPolyline = ReturnType<typeof createSmoothedBoundaryPolylines>["coast"][number];
const STROKE_SEGMENT_MARKER = "::segment:";
const STROKE_JOIN_TOLERANCE = 1e-3;

export function createBoundaryInstanceGeometry(
  map: MapDocument,
  coastline: readonly BoundaryPolyline[] = createSmoothedCoastlinePolylines(map, 2),
  prepared?: { raster: BoundarySegment[]; vectors: readonly MapVectorBoundary[]; missing?: readonly MapVectorBoundary[] },
  coastGeometry?: Float32Array
): BoundaryInstanceGeometry {
  const sourceTopology = hasSourceContourTopology(map);
  
  const missing = sourceTopology && !prepared ? createMissingSourceBoundaries(map) : undefined;
  const boundaries = missing?.boundaries.length || prepared?.missing?.length
    ? [...mapVectorBoundaries(map), ...(prepared?.missing ?? missing!.boundaries)] : mapVectorBoundaries(map);
  const segments = prepared?.raster ?? (sourceTopology ? missing!.segments : createCoalescedInternalSegments(map));
  const smoothed = createSmoothedBoundaryPolylines(segments, {
    coastIterations: 0,
    internalIterations: 2,
    internalGridSize: map.gridSize,
    fixedJunctions: vectorBoundaryJunctions(boundaries)
  });
  const land = joinRasterBoundaryEndpoints(map, smoothed.land, boundaries, "land");
  const sea = joinRasterBoundaryEndpoints(map, smoothed.sea, boundaries, "sea");
  if ((mapContentLayer(map)?.sourceCoastVersion ?? 0) >= SOURCE_COAST_COMPATIBILITY_VERSION && hasCompleteVectorCoastline(map)) {
    const alignedLand = snapInternalBoundaryEndpointsToCoastline(map, land, coastline);
    const alignedSea = snapInternalBoundaryEndpointsToCoastline(map, sea, coastline);
    
    
    appendVectorBoundaryPolylines(map, boundaries, alignedLand, alignedSea, prepared?.vectors);
    return { coastline, coast: coastGeometry ?? createKindGeometry(orientCoastlinePolylines(map, coastline)),
      land: createKindGeometry(alignedLand), sea: createKindGeometry(alignedSea) };
  }
  appendVectorBoundaryPolylines(map, boundaries, land, sea, prepared?.vectors);
  return {
    coastline,
    coast: coastGeometry ?? createKindGeometry(orientCoastlinePolylines(map, coastline)),
    land: createKindGeometry(snapInternalBoundaryEndpointsToCoastline(map, land, coastline)),
    sea: createKindGeometry(snapInternalBoundaryEndpointsToCoastline(map, sea, coastline))
  };
}

export function createTerrainCoastlineInstanceGeometry(
  map: MapDocument,
  coastline: readonly BoundaryPolyline[] = createTerrainCoastlinePolylines(map, 2)
): Float32Array {
  return createKindGeometry(orientCoastlinePolylines(map, coastline));
}

export function createBoundaryInstanceGeometryInBounds(
  map: MapDocument,
  bounds: Rect,
  coastline: readonly BoundaryPolyline[] = createSmoothedCoastlinePolylinesInBounds(map, bounds, 2)
): BoundaryInstanceGeometry {
  const scanBounds = expandMapBounds(map, bounds, map.gridSize * 5);
  const isJunction = (point: Point): boolean =>
    (scanBounds.x === 0 || point.x > scanBounds.x + 1e-4)
    && (scanBounds.y === 0 || point.y > scanBounds.y + 1e-4)
    && (scanBounds.x + scanBounds.width === map.width || point.x < scanBounds.x + scanBounds.width - 1e-4)
    && (scanBounds.y + scanBounds.height === map.height || point.y < scanBounds.y + scanBounds.height - 1e-4);
  const boundaries = mapVectorBoundaries(map).filter((boundary) =>
    boundary.bounds.x <= scanBounds.x + scanBounds.width &&
    boundary.bounds.x + boundary.bounds.width >= scanBounds.x &&
    boundary.bounds.y <= scanBounds.y + scanBounds.height &&
    boundary.bounds.y + boundary.bounds.height >= scanBounds.y);
  const sourceTopology = hasSourceContourTopology(map);
  const missing = sourceTopology ? createMissingSourceBoundaries(map) : undefined;
  if (missing) boundaries.push(...missing.boundaries.filter((boundary) =>
    boundary.bounds.x <= scanBounds.x + scanBounds.width &&
    boundary.bounds.x + boundary.bounds.width >= scanBounds.x &&
    boundary.bounds.y <= scanBounds.y + scanBounds.height &&
    boundary.bounds.y + boundary.bounds.height >= scanBounds.y));
  const localMap: MapDocument = {
    ...map,
    visualLayers: map.visualLayers.map((layer) => layer.kind === "map"
      ? { ...layer, vectorBoundaries: boundaries } : layer)
  };
  const segments = missing ? missing.segments : createCoalescedInternalSegments(localMap, scanBounds);
  const smoothed = createSmoothedBoundaryPolylines(segments, {
    coastIterations: 0,
    internalIterations: 2,
    internalGridSize: map.gridSize,
    fixedJunctions: vectorBoundaryJunctions(boundaries)
  });
  const land = joinRasterBoundaryEndpoints(map, smoothed.land, boundaries, "land");
  const sea = joinRasterBoundaryEndpoints(map, smoothed.sea, boundaries, "sea");
  appendVectorBoundaryPolylines(map, boundaries, land, sea);
  return retainBoundaryGeometryBounds({
    coastline,
    coast: createKindGeometry(orientCoastlinePolylines(map, coastline)),
    land: createKindGeometry(snapInternalBoundaryEndpointsToCoastline(map, land, coastline), isJunction),
    sea: createKindGeometry(snapInternalBoundaryEndpointsToCoastline(map, sea, coastline), isJunction)
  }, bounds);
}

export function createVectorBoundaryInstanceGeometry(
  map: MapDocument,
  boundaries: readonly MapVectorBoundary[]
): BoundaryInstanceGeometry {
  const land: BoundaryPolyline[] = [];
  const sea: BoundaryPolyline[] = [];
  appendVectorBoundaryPolylines(map, boundaries, land, sea);
  const coast = createSmoothedCoastlinePolylines(map);
  return {
    coast: new Float32Array(),
    land: createKindGeometry(snapInternalBoundaryEndpointsToCoastline(map, land, coast)),
    sea: createKindGeometry(snapInternalBoundaryEndpointsToCoastline(map, sea, coast))
  };
}

function appendVectorBoundaryPolylines(
  map: MapDocument,
  boundaries: readonly MapVectorBoundary[],
  land: BoundaryPolyline[],
  sea: BoundaryPolyline[],
  coalesced?: readonly MapVectorBoundary[]
): void {
  const strokeGroups = new Map<string, {
    target: BoundaryPolyline[];
    segments: Array<{ order: number; points: Point[] }>;
  }>();
  for (const boundary of coalesced ?? coalesceMapVectorBoundaries(boundaries)) {
    const kind = mapVectorBoundaryKind(map, boundary);
    if (kind === null || kind === "coast" || boundary.points.length < 2) continue;
    const target = kind === "land" ? land : sea;
    const strokeSegment = boundary.closed ? null : parseStrokeSegmentId(boundary.id);
    if (strokeSegment) {
      const key = `${kind}:${strokeSegment.groupId}`;
      const group = strokeGroups.get(key) ?? { target, segments: [] };
      group.segments.push({
        order: strokeSegment.order,
        points: boundary.points
      });
      strokeGroups.set(key, group);
      continue;
    }
    target.push({
      closed: boundary.closed,
      points: boundary.points
    });
  }
  for (const group of strokeGroups.values()) {
    group.segments.sort((left, right) => left.order - right.order);
    for (const points of joinStrokeSegments(group.segments)) {
      group.target.push({ closed: false, points });
    }
  }
}

function parseStrokeSegmentId(id: string): { groupId: string; order: number } | null {
  const markerIndex = id.lastIndexOf(STROKE_SEGMENT_MARKER);
  if (markerIndex <= 0) return null;
  const order = Number(id.slice(markerIndex + STROKE_SEGMENT_MARKER.length));
  if (!Number.isInteger(order) || order < 0) return null;
  return { groupId: id.slice(0, markerIndex), order };
}

function joinStrokeSegments(
  segments: readonly { order: number; points: readonly Point[] }[]
): Point[][] {
  const joined: Point[][] = [];
  let current: Point[] = [];
  for (const segment of segments) {
    const points = segment.points.map((point) => ({ ...point }));
    if (points.length < 2) continue;
    if (current.length === 0) {
      current = points;
      continue;
    }
    const currentEnd = current.at(-1)!;
    if (pointsWithinTolerance(currentEnd, points[0]!, STROKE_JOIN_TOLERANCE)) {
      appendStrokeContinuation(current, points);
      continue;
    }
    if (pointsWithinTolerance(currentEnd, points.at(-1)!, STROKE_JOIN_TOLERANCE)) {
      appendStrokeContinuation(current, points.reverse());
      continue;
    }
    joined.push(current);
    current = points;
  }
  if (current.length >= 2) joined.push(current);
  return joined;
}

function appendStrokeContinuation(current: Point[], continuation: readonly Point[]): void {
  const currentEnd = current.at(-1)!;
  const nextStart = continuation[0]!;
  if (!pointsWithinTolerance(currentEnd, nextStart, 1e-9)) current.push({ ...nextStart });
  current.push(...continuation.slice(1).map((point) => ({ ...point })));
}

function pointsWithinTolerance(left: Point, right: Point, tolerance: number): boolean {
  return Math.hypot(left.x - right.x, left.y - right.y) <= tolerance;
}

export function appendBoundaryInstanceGeometry(
  base: BoundaryInstanceGeometry,
  addition: BoundaryInstanceGeometry
): BoundaryInstanceGeometry {
  return {
    coastline: addition.coastline ?? base.coastline,
    coast: appendGeometry(base.coast, addition.coast),
    land: appendGeometry(base.land, addition.land),
    sea: appendGeometry(base.sea, addition.sea)
  };
}

export function createCoalescedInternalSegments(map: MapDocument, bounds?: Rect, coverage?: ExactInternalBoundaryCoverage): BoundarySegment[] {
  const completed: BoundarySegment[] = [];
  const runs = new Map<number, BoundarySegment>();
  const axisSize = Math.max(map.width, map.height) / map.gridSize + 1;
  const startCellX = bounds ? Math.floor(bounds.x / map.gridSize) : 0;
  const startCellY = bounds ? Math.floor(bounds.y / map.gridSize) : 0;
  const endCellX = bounds ? Math.ceil((bounds.x + bounds.width) / map.gridSize) : map.width / map.gridSize;
  const endCellY = bounds ? Math.ceil((bounds.y + bounds.height) / map.gridSize) : map.height / map.gridSize;
  visitInternalMapBoundaries(map, (x1, y1, x2, y2, kind, areaA = -1, areaB = -1) => {
    const vertical = x1 === x2;
    const left = Math.min(areaA, areaB);
    const right = Math.max(areaA, areaB);
    const pair = (left + 1) * 32769 + right + 1;
    const key = (pair * axisSize + (vertical ? x1 : y1) / map.gridSize) * 2 + Number(vertical);
    const current = runs.get(key);
    if (current && current.x2 === x1 && current.y2 === y1) {
      current.x2 = x2;
      current.y2 = y2;
      return;
    }
    if (current) completed.push(current);
    runs.set(key, { x1, y1, x2, y2, kind });
  }, startCellX, startCellY, endCellX, endCellY, coverage);
  for (const run of runs.values()) completed.push(run);
  return completed;
}

function expandMapBounds(map: MapDocument, bounds: Rect, padding: number): Rect {
  const left = Math.max(0, bounds.x - padding);
  const top = Math.max(0, bounds.y - padding);
  const right = Math.min(map.width, bounds.x + bounds.width + padding);
  const bottom = Math.min(map.height, bounds.y + bounds.height + padding);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function retainBoundaryGeometryBounds(
  geometry: BoundaryInstanceGeometry,
  bounds: Rect
): BoundaryInstanceGeometry {
  return {
    coastline: geometry.coastline,
    coast: retainSegmentsInBounds(geometry.coast, bounds),
    land: retainSegmentsInBounds(geometry.land, bounds),
    sea: retainSegmentsInBounds(geometry.sea, bounds)
  };
}

function retainSegmentsInBounds(source: Float32Array, bounds: Rect): Float32Array {
  return clipBoundarySegments(source, bounds, true);
}

export function clipBoundarySegments(source: Float32Array, bounds: Rect, inside: boolean): Float32Array {
  const result = new Float32Builder();
  for (let offset = 0; offset < source.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    const x = source[offset]!, y = source[offset + 1]!;
    const dx = source[offset + 2]! - x, dy = source[offset + 3]! - y;
    let enter = 0, leave = 1;
    const clipAxis = (origin: number, delta: number, min: number, max: number): boolean => {
      if (delta === 0) return origin >= min && origin <= max;
      const first = (min - origin) / delta, last = (max - origin) / delta;
      enter = Math.max(enter, Math.min(first, last));
      leave = Math.min(leave, Math.max(first, last));
      return enter < leave;
    };
    const intersects = clipAxis(x, dx, bounds.x, bounds.x + bounds.width)
      && clipAxis(y, dy, bounds.y, bounds.y + bounds.height);
    const append = (start: number, end: number): void => {
      if (end <= start) return;
      const flags = source[offset + 5]!;
      result.push(x + dx * start, y + dy * start, x + dx * end, y + dy * end,
        source[offset + 4]! + Math.hypot(dx, dy) * start,
        (start === 0 ? flags & BOUNDARY_ENDPOINT_START : 0)
          | (end === 1 ? flags & BOUNDARY_ENDPOINT_END : 0)
          | (flags & (BOUNDARY_PATH_START | BOUNDARY_PATH_END)), source[offset + 6]!);
    };
    if (inside) {
      if (intersects) append(enter, leave);
    } else if (intersects) {
      append(0, enter);
      append(leave, 1);
    } else append(0, 1);
  }
  return result.finish();
}

export function createBoundaryPath(geometry: Float32Array): Path2D {
  const path = new Path2D();
  let startX = Number.NaN;
  let startY = Number.NaN;
  let previousX = Number.NaN;
  let previousY = Number.NaN;
  for (let offset = 0; offset < geometry.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    const x1 = geometry[offset]!;
    const y1 = geometry[offset + 1]!;
    const x2 = geometry[offset + 2]!;
    const y2 = geometry[offset + 3]!;
    if (geometry[offset + 4] === 0 || x1 !== previousX || y1 !== previousY) {
      startX = x1;
      startY = y1;
      path.moveTo(x1, y1);
    }
    path.lineTo(x2, y2);
    if (x2 === startX && y2 === startY) path.closePath();
    previousX = x2;
    previousY = y2;
  }
  return path;
}

export function coastlinePolylinesFromInstances(source: Float32Array): BoundaryPolyline[] {
  const result: BoundaryPolyline[] = [];
  let line: BoundaryPolyline | undefined;
  for (let offset = 0; offset + BOUNDARY_INSTANCE_STRIDE <= source.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    const start = { x: source[offset]!, y: source[offset + 1]! };
    const end = { x: source[offset + 2]!, y: source[offset + 3]! };
    if (!line || source[offset + 4] === 0) {
      line = { points: [start], closed: false };
      result.push(line);
    }
    if (end.x === line.points[0]!.x && end.y === line.points[0]!.y) line.closed = true;
    else line.points.push(end);
  }
  return result;
}

const polylineGeometries = new WeakMap<readonly Point[], { closed: boolean; data: Float32Array }>();

function createKindGeometry(
  polylines: ReturnType<typeof createSmoothedBoundaryPolylines>["coast"],
  isJunction?: (point: Point) => boolean
): Float32Array {
  if (!isJunction) {
    const chunks = polylines.map(polyline => {
      const previous = polylineGeometries.get(polyline.points);
      if (previous?.closed === polyline.closed) return previous.data;
      const builder = new Float32Builder(Math.max(BOUNDARY_INSTANCE_STRIDE, polyline.points.length*BOUNDARY_INSTANCE_STRIDE));
      appendPolyline(builder, collapseCollinearPoints(polyline.points, polyline.closed), polyline.closed);
      const data = builder.finish();
      polylineGeometries.set(polyline.points, { closed: polyline.closed, data });
      return data;
    });
    const result = new Float32Array(chunks.reduce((sum, chunk) => sum+chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return result;
  }
  const builder = new Float32Builder();
  for (const polyline of polylines) {
    appendPolyline(builder, collapseCollinearPoints(polyline.points, polyline.closed), polyline.closed, isJunction);
  }
  return builder.finish();
}

function orientCoastlinePolylines(
  map: MapDocument,
  polylines: readonly BoundaryPolyline[]
): BoundaryPolyline[] {
  return polylines.map((polyline) => {
    const points = polyline.points.map((point) => ({ ...point }));
    const positiveNormalIsLand = coastlinePositiveNormalIsLand(map, points, polyline.closed);
    return {
      closed: polyline.closed,
      points: positiveNormalIsLand ? points : points.reverse()
    };
  });
}

function coastlinePositiveNormalIsLand(
  map: MapDocument,
  points: readonly Point[],
  closed: boolean
): boolean {
  const segmentCount = closed ? points.length : points.length - 1;
  for (let index = 0; index < segmentCount; index += 1) {
    const start = points[index]!;
    const end = points[(index + 1) % points.length]!;
    const deltaX = end.x - start.x;
    const deltaY = end.y - start.y;
    const length = Math.hypot(deltaX, deltaY);
    if (length <= 1e-6) continue;
    const midpoint = { x: (start.x + end.x) * 0.5, y: (start.y + end.y) * 0.5 };
    const normal = { x: -deltaY / length, y: deltaX / length };
    for (const distanceFactor of [0.25, 0.5, 0.75]) {
      const sampleDistance = map.gridSize * distanceFactor;
      const positive = terrainAtPoint(
        map,
        midpoint.x + normal.x * sampleDistance,
        midpoint.y + normal.y * sampleDistance
      );
      const negative = terrainAtPoint(
        map,
        midpoint.x - normal.x * sampleDistance,
        midpoint.y - normal.y * sampleDistance
      );
      if (positive !== null && negative !== null && positive !== negative) return positive === "land";
    }
  }
  return true;
}

function terrainAtPoint(map: MapDocument, x: number, y: number): "land" | "sea" | null {
  if (map.wrapX) x = (x % map.width + map.width) % map.width;
  if (x < 0 || x >= map.width || y < 0 || y >= map.height) return null;
  const gridWidth = map.width / map.gridSize;
  const cellX = Math.min(gridWidth - 1, Math.floor(x / map.gridSize));
  const cellY = Math.min(map.height / map.gridSize - 1, Math.floor(y / map.gridSize));
  const areaId = map.areaIds[cellY * gridWidth + cellX] ?? -1;
  return areaVisualTerrain(map.areas[areaId]) ?? null;
}

function appendGeometry(base: Float32Array, addition: Float32Array): Float32Array {
  if (addition.length === 0) return base;
  const result = new Float32Array(base.length + addition.length);
  result.set(base);
  result.set(addition, base.length);
  return result;
}

function collapseCollinearPoints(points: readonly Point[], closed: boolean): Point[] {
  if (points.length < 3) return points.map((point) => ({ ...point }));
  const result: Point[] = [];
  for (let index = 0; index < points.length; index += 1) {
    if (!closed && (index === 0 || index === points.length - 1)) {
      result.push({ ...points[index]! });
      continue;
    }
    const previous = points[(index - 1 + points.length) % points.length]!;
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    const incomingX = current.x - previous.x;
    const incomingY = current.y - previous.y;
    const outgoingX = next.x - current.x;
    const outgoingY = next.y - current.y;
    const cross = incomingX * outgoingY - incomingY * outgoingX;
    const dot = incomingX * outgoingX + incomingY * outgoingY;
    if (Math.abs(cross) <= 1e-6 && dot >= 0) continue;
    result.push({ ...current });
  }
  return closed && result.length < 3 ? points.map((point) => ({ ...point })) : result;
}

function appendPolyline(builder: Float32Builder, points: readonly Point[], closed: boolean,
  isJunction?: (point: Point) => boolean): void {
  if (points.length < 2) return;
  let distance = 0;
  const segmentCount = closed ? points.length : points.length - 1;
  const pathLength = closed ? -1 : points.slice(1).reduce((sum, point, i) =>
    sum + Math.hypot(point.x - points[i]!.x, point.y - points[i]!.y), 0);
  
  const startsAtJunction = !closed && (!isJunction || isJunction(points[0]!));
  const endsAtJunction = !closed && (!isJunction || isJunction(points.at(-1)!));
  for (let index = 0; index < segmentCount; index += 1) {
    const start = points[index]!;
    const end = points[(index + 1) % points.length]!;
    const endpointFlags = (startsAtJunction ? BOUNDARY_PATH_START : 0)
      | (endsAtJunction ? BOUNDARY_PATH_END : 0)
      | (startsAtJunction && index === 0 ? BOUNDARY_ENDPOINT_START : 0)
      | (endsAtJunction && index === segmentCount - 1 ? BOUNDARY_ENDPOINT_END : 0);
    builder.push(start.x, start.y, end.x, end.y, distance, endpointFlags, pathLength);
    distance += Math.hypot(end.x - start.x, end.y - start.y);
  }
}

class Float32Builder {
  private buffer: Float32Array;
  private length = 0;

  constructor(capacity = 4096) { this.buffer = new Float32Array(capacity); }

  push(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    distance: number,
    endpointFlags: number,
    pathLength: number
  ): void {
    this.ensureCapacity(BOUNDARY_INSTANCE_STRIDE);
    this.buffer[this.length] = startX;
    this.buffer[this.length + 1] = startY;
    this.buffer[this.length + 2] = endX;
    this.buffer[this.length + 3] = endY;
    this.buffer[this.length + 4] = distance;
    this.buffer[this.length + 5] = endpointFlags;
    this.buffer[this.length + 6] = pathLength;
    this.length += BOUNDARY_INSTANCE_STRIDE;
  }

  finish(): Float32Array {
    return this.buffer.slice(0, this.length);
  }

  private ensureCapacity(required: number): void {
    if (this.length + required <= this.buffer.length) return;
    const next = new Float32Array(this.buffer.length * 2);
    next.set(this.buffer);
    this.buffer = next;
  }
}
