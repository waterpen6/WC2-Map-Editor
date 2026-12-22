import type {
  MapContentVisualLayer,
  MapDocument,
  MapVectorAreaShape,
  MapVectorBoundary,
  MapVisualLayer,
  Point,
  Rect
} from "./types";
import { PackedRTree } from "./spatial-index";
import {
  coalesceMapVectorBoundaries,
  normalizeMapVectorAreaShapes
} from "./vector-topology-normalization";

const VECTOR_JUNCTION_TOLERANCE = 1e-4;

interface IndexedVectorBoundarySegment {
  index: number;
  boundaryIndex: number;
  segmentIndex: number;
  segmentCount: number;
  closed: boolean;
  start: Point;
  end: Point;
}

interface IndexedVectorAreaShape {
  shape: MapVectorAreaShape;
  order: number;
}

interface ResolvedBoundarySegment {
  start: Point;
  end: Point;
  areaA: number;
  areaB: number;
}

const vectorAreaShapeIndexes = new WeakMap<
  MapVectorAreaShape[],
  PackedRTree<IndexedVectorAreaShape>
>();

export function mapContentLayer(map: Pick<MapDocument, "visualLayers">): MapContentVisualLayer | undefined {
  return Array.isArray(map.visualLayers)
    ? map.visualLayers.find((layer): layer is MapContentVisualLayer => layer.kind === "map")
    : undefined;
}

function copyLayersForMapTopologyUpdate(
  layers: readonly MapVisualLayer[]
): { layers: MapVisualLayer[]; mapLayer?: MapContentVisualLayer } {
  const result = layers.map((layer): MapVisualLayer => {
    if (layer.kind === "map") {
      return {
        ...layer,
        vectorBoundaries: [...layer.vectorBoundaries],
        vectorAreaShapes: [...layer.vectorAreaShapes]
      };
    }
    if (layer.kind === "linework") return { ...layer, strokes: [...layer.strokes] };
    if (layer.kind === "paint") return { ...layer, strokes: [...layer.strokes] };
    return { ...layer, asset: { ...layer.asset } };
  });
  const index = result.findIndex((layer) => layer.kind === "map");
  if (index < 0) return { layers: result };
  const mapLayer = result[index] as MapContentVisualLayer;
  return { layers: result, mapLayer };
}

export function mapVectorBoundaries(map: Pick<MapDocument, "visualLayers">): readonly MapVectorBoundary[] {
  return mapContentLayer(map)?.vectorBoundaries ?? [];
}

export function mapVectorAreaShape(
  map: Pick<MapDocument, "visualLayers">,
  areaId: number
): MapVectorAreaShape | undefined {
  return mapContentLayer(map)?.vectorAreaShapes.find((shape) => shape.areaId === areaId);
}

export function vectorAreaAtPoint(
  map: Pick<MapDocument, "visualLayers">,
  point: Point
): number | null {
  const shapes = mapContentLayer(map)?.vectorAreaShapes;
  if (!shapes || shapes.length === 0) return null;
  const padding = VECTOR_JUNCTION_TOLERANCE;
  const matches = vectorAreaShapeIndex(shapes).search({
    x: point.x - padding,
    y: point.y - padding,
    width: padding * 2,
    height: padding * 2
  });
  let owner: IndexedVectorAreaShape | undefined;
  for (const candidate of matches) {
    if (owner && owner.order <= candidate.order) continue;
    if (pointInVectorAreaShape(point, candidate.shape)) owner = candidate;
  }
  return owner?.shape.areaId ?? null;
}

function vectorAreaShapeIndex(
  shapes: MapVectorAreaShape[]
): PackedRTree<IndexedVectorAreaShape> {
  const cached = vectorAreaShapeIndexes.get(shapes);
  if (cached) return cached;
  const index = new PackedRTree(shapes.map((shape, order) => ({
    bounds: vectorShapeBounds(shape),
    value: { shape, order }
  })));
  vectorAreaShapeIndexes.set(shapes, index);
  return index;
}

export function addMapVectorSplit(
  layers: readonly MapVisualLayer[],
  boundary: MapVectorBoundary,
  shapes: readonly MapVectorAreaShape[]
): MapVisualLayer[] {
  return addMapVectorSplits(layers, [{ boundary, shapes }]);
}

export function addMapVectorSplits(
  layers: readonly MapVisualLayer[],
  splits: readonly {
    boundary: MapVectorBoundary;
    shapes: readonly MapVectorAreaShape[];
  }[]
): MapVisualLayer[] {
  const result = copyLayersForMapTopologyUpdate(layers);
  const mapLayer = result.mapLayer;
  if (!mapLayer || splits.length === 0) return result.layers;
  const boundaryIds = new Set(splits.map((split) => split.boundary.id));
  const shapeIds = new Set(splits.flatMap((split) => split.shapes.map((shape) => shape.areaId)));
  const retainedBoundaries = mapLayer.vectorBoundaries.filter((candidate) => !boundaryIds.has(candidate.id));
  const incomingBoundaries = structuredClone(splits.map((split) => split.boundary));
  const incomingEndpoints = collectOpenBoundaryEndpoints(incomingBoundaries);
  const retainedEndpoints = collectOpenBoundaryEndpoints(retainedBoundaries);
  const retainedCrossings = collectBoundaryIntersections(retainedBoundaries, incomingBoundaries);
  const incomingCrossings = collectBoundaryIntersections(incomingBoundaries, incomingBoundaries, true);
  const retainedJunctions = indexJunctions([...incomingEndpoints, ...retainedCrossings]);
  const incomingJunctions = indexJunctions([
    ...retainedEndpoints,
    ...incomingEndpoints,
    ...retainedCrossings,
    ...incomingCrossings
  ]);
  mapLayer.vectorBoundaries = [
    ...retainedBoundaries.map((boundary) => insertBoundaryJunctions(boundary, retainedJunctions)),
    ...incomingBoundaries.map((boundary) => insertBoundaryJunctions(boundary, incomingJunctions))
  ];
  mapLayer.vectorAreaShapes = [
    ...mapLayer.vectorAreaShapes.filter((shape) => !shapeIds.has(shape.areaId)),
    ...structuredClone(splits.flatMap((split) => [...split.shapes]))
  ];
  return result.layers;
}

function collectOpenBoundaryEndpoints(boundaries: readonly MapVectorBoundary[]): Point[] {
  const endpoints: Point[] = [];
  for (const boundary of boundaries) {
    if (boundary.closed || boundary.points.length < 2) continue;
    endpoints.push({ ...boundary.points[0]! }, { ...boundary.points.at(-1)! });
  }
  return endpoints;
}

function collectBoundaryIntersections(
  references: readonly MapVectorBoundary[],
  candidates: readonly MapVectorBoundary[],
  sameCollection = false
): Point[] {
  const referenceSegments = createIndexedBoundarySegments(references);
  if (referenceSegments.length === 0 || candidates.length === 0) return [];
  const index = new PackedRTree(referenceSegments.map((segment) => ({
    bounds: expandedSegmentBounds(segment.start, segment.end, VECTOR_JUNCTION_TOLERANCE),
    value: segment
  })));
  const intersections: Point[] = [];
  for (const segment of createIndexedBoundarySegments(candidates)) {
    const matches = index.search(expandedSegmentBounds(
      segment.start,
      segment.end,
      VECTOR_JUNCTION_TOLERANCE
    ));
    for (const reference of matches) {
      if (sameCollection && (
        reference.index >= segment.index || adjacentVectorBoundarySegments(reference, segment)
      )) continue;
      const intersection = vectorSegmentIntersection(reference, segment);
      if (intersection && !intersections.some((point) => samePoint(point, intersection))) {
        intersections.push(intersection);
      }
    }
  }
  return intersections;
}

function createIndexedBoundarySegments(
  boundaries: readonly MapVectorBoundary[]
): IndexedVectorBoundarySegment[] {
  const segments: IndexedVectorBoundarySegment[] = [];
  for (let boundaryIndex = 0; boundaryIndex < boundaries.length; boundaryIndex += 1) {
    const boundary = boundaries[boundaryIndex]!;
    const segmentCount = boundary.closed ? boundary.points.length : boundary.points.length - 1;
    for (let segmentIndex = 0; segmentIndex < segmentCount; segmentIndex += 1) {
      segments.push({
        index: segments.length,
        boundaryIndex,
        segmentIndex,
        segmentCount,
        closed: boundary.closed,
        start: boundary.points[segmentIndex]!,
        end: boundary.points[(segmentIndex + 1) % boundary.points.length]!
      });
    }
  }
  return segments;
}

function adjacentVectorBoundarySegments(
  left: IndexedVectorBoundarySegment,
  right: IndexedVectorBoundarySegment
): boolean {
  if (left.boundaryIndex !== right.boundaryIndex) return false;
  const distance = Math.abs(left.segmentIndex - right.segmentIndex);
  return distance === 1 || left.closed && distance === left.segmentCount - 1;
}

function vectorSegmentIntersection(
  left: Pick<IndexedVectorBoundarySegment, "start" | "end">,
  right: Pick<IndexedVectorBoundarySegment, "start" | "end">
): Point | null {
  const leftX = left.end.x - left.start.x;
  const leftY = left.end.y - left.start.y;
  const rightX = right.end.x - right.start.x;
  const rightY = right.end.y - right.start.y;
  const denominator = leftX * rightY - leftY * rightX;
  const scale = Math.max(1, Math.hypot(leftX, leftY) * Math.hypot(rightX, rightY));
  if (Math.abs(denominator) <= scale * 1e-10) return null;
  const originX = right.start.x - left.start.x;
  const originY = right.start.y - left.start.y;
  const leftRatio = (originX * rightY - originY * rightX) / denominator;
  const rightRatio = (originX * leftY - originY * leftX) / denominator;
  const leftTolerance = VECTOR_JUNCTION_TOLERANCE /
    Math.max(VECTOR_JUNCTION_TOLERANCE, Math.hypot(leftX, leftY));
  const rightTolerance = VECTOR_JUNCTION_TOLERANCE /
    Math.max(VECTOR_JUNCTION_TOLERANCE, Math.hypot(rightX, rightY));
  if (
    leftRatio < -leftTolerance || leftRatio > 1 + leftTolerance ||
    rightRatio < -rightTolerance || rightRatio > 1 + rightTolerance
  ) return null;
  return {
    x: left.start.x + leftX * Math.max(0, Math.min(1, leftRatio)),
    y: left.start.y + leftY * Math.max(0, Math.min(1, leftRatio))
  };
}

function expandedSegmentBounds(start: Point, end: Point, padding: number): Rect {
  return {
    x: Math.min(start.x, end.x) - padding,
    y: Math.min(start.y, end.y) - padding,
    width: Math.abs(end.x - start.x) + padding * 2,
    height: Math.abs(end.y - start.y) + padding * 2
  };
}

function insertBoundaryJunctions(
  boundary: MapVectorBoundary,
  junctions: PackedRTree<Point>
): MapVectorBoundary {
  if (boundary.points.length < 2) return boundary;
  const points: Point[] = [];
  const segmentCount = boundary.closed ? boundary.points.length : boundary.points.length - 1;
  for (let index = 0; index < segmentCount; index += 1) {
    const start = boundary.points[index]!;
    const end = boundary.points[(index + 1) % boundary.points.length]!;
    if (points.length === 0) points.push({ ...start });
    const segmentLength = Math.hypot(end.x - start.x, end.y - start.y);
    const endpointRatioTolerance = VECTOR_JUNCTION_TOLERANCE /
      Math.max(VECTOR_JUNCTION_TOLERANCE, segmentLength);
    const insertions = junctions.search(expandedSegmentBounds(start, end, VECTOR_JUNCTION_TOLERANCE)).flatMap((junction) => {
      const projection = projectPointToSegment(junction, start, end);
      return projection.distance <= VECTOR_JUNCTION_TOLERANCE &&
        projection.ratio > endpointRatioTolerance &&
        projection.ratio < 1 - endpointRatioTolerance
        ? [{ ratio: projection.ratio, point: { ...junction } }]
        : [];
    }).sort((left, right) => left.ratio - right.ratio);
    for (const insertion of insertions) appendDistinctPoint(points, insertion.point);
    if (!boundary.closed || index + 1 < segmentCount) appendDistinctPoint(points, end);
  }
  if (points.length === boundary.points.length && points.every((point, index) => samePoint(point, boundary.points[index]!))) {
    return boundary;
  }
  return {
    ...boundary,
    points,
    bounds: pointsBounds(points)
  };
}

function indexJunctions(points: readonly Point[]): PackedRTree<Point> {
  return new PackedRTree(points.map((point) => ({
    bounds: { x: point.x, y: point.y, width: 0, height: 0 }, value: point
  })));
}

function appendDistinctPoint(points: Point[], point: Point): void {
  const previous = points.at(-1);
  if (!previous || !samePoint(previous, point)) points.push({ ...point });
}

function samePoint(left: Point, right: Point): boolean {
  return Math.hypot(left.x - right.x, left.y - right.y) <= VECTOR_JUNCTION_TOLERANCE;
}

function projectPointToSegment(
  point: Point,
  start: Point,
  end: Point
): { distance: number; ratio: number } {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const ratio = lengthSquared <= 1e-12
    ? 0
    : Math.max(0, Math.min(1, ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared));
  return {
    ratio,
    distance: Math.hypot(
      point.x - start.x - deltaX * ratio,
      point.y - start.y - deltaY * ratio
    )
  };
}

function pointsBounds(points: readonly Point[]): MapVectorBoundary["bounds"] {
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

export function invalidateMapVectorTopology(
  layers: readonly MapVisualLayer[],
  affectedAreaIds: Iterable<number>
): MapVisualLayer[] {
  const result = copyLayersForMapTopologyUpdate(layers);
  const mapLayer = result.mapLayer;
  if (!mapLayer) return result.layers;
  const invalidated = new Set(affectedAreaIds);
  const neighbors = new Map<number, number[]>();
  const connect = (source: number, target: number): void => {
    const adjacent = neighbors.get(source);
    if (adjacent) adjacent.push(target);
    else neighbors.set(source, [target]);
  };
  for (const boundary of mapLayer.vectorBoundaries) {
    connect(boundary.areaA, boundary.areaB);
    connect(boundary.areaB, boundary.areaA);
  }
  const queue = [...invalidated];
  for (let head = 0; head < queue.length; head += 1) {
    for (const neighbor of neighbors.get(queue[head]!) ?? []) {
      if (invalidated.has(neighbor)) continue;
      invalidated.add(neighbor);
      queue.push(neighbor);
    }
  }
  mapLayer.vectorBoundaries = mapLayer.vectorBoundaries.filter((boundary) =>
    !invalidated.has(boundary.areaA) && !invalidated.has(boundary.areaB)
  );
  mapLayer.vectorAreaShapes = mapLayer.vectorAreaShapes.filter((shape) => !invalidated.has(shape.areaId));
  return result.layers;
}

export function removeMapVectorTopologyForAreas(
  layers: readonly MapVisualLayer[],
  affectedAreaIds: Iterable<number>
): MapVisualLayer[] {
  const result = copyLayersForMapTopologyUpdate(layers);
  const mapLayer = result.mapLayer;
  if (!mapLayer) return result.layers;
  const affected = new Set(affectedAreaIds);
  mapLayer.vectorBoundaries = mapLayer.vectorBoundaries.filter((boundary) =>
    !affected.has(boundary.areaA) && !affected.has(boundary.areaB)
  );
  mapLayer.vectorAreaShapes = mapLayer.vectorAreaShapes.filter((shape) => !affected.has(shape.areaId));
  if (affected.size && mapLayer.sourceCoastVersion !== undefined) {
    mapLayer.sourceCoastVersion = Math.min(mapLayer.sourceCoastVersion, 6);
  }
  return result.layers;
}

export function remapMapVectorTopology(
  layers: readonly MapVisualLayer[],
  resolveAreaId: (areaId: number) => number | null
): MapVisualLayer[] {
  const result = copyLayersForMapTopologyUpdate(layers);
  const mapLayer = result.mapLayer;
  if (!mapLayer) return result.layers;
  if (mapLayer.vectorBoundaries.every(boundary =>
    (boundary.areaA < 0 || resolveAreaId(boundary.areaA) === boundary.areaA)
    && (boundary.areaB < 0 || resolveAreaId(boundary.areaB) === boundary.areaB))
    && mapLayer.vectorAreaShapes.every(shape => resolveAreaId(shape.areaId) === shape.areaId)) return result.layers;
  const changedPairs = new Set<number>();
  const tolerance = (mapLayer.sourceCoastVersion ?? 0) >= 9 ? 1e-7 : undefined;
  const pairKey = (a: number, b: number) => (Math.min(a, b) + 1) * 65536 + Math.max(a, b) + 1;
  const remapped = mapLayer.vectorBoundaries.flatMap((boundary) => {
    const areaA = boundary.areaA < 0 ? boundary.areaA : resolveAreaId(boundary.areaA);
    const areaB = boundary.areaB < 0 ? boundary.areaB : resolveAreaId(boundary.areaB);
    if (areaA === null || areaB === null || areaA === areaB) return [];
    if (areaA === boundary.areaA && areaB === boundary.areaB) return [boundary];
    changedPairs.add(pairKey(areaA, areaB));
    return [{ ...boundary, areaA, areaB }];
  });
  mapLayer.vectorBoundaries = [
    ...remapped.filter(boundary => !changedPairs.has(pairKey(boundary.areaA, boundary.areaB))),
    ...coalesceMapVectorBoundaries(remapped.filter(boundary => changedPairs.has(pairKey(boundary.areaA, boundary.areaB))), tolerance)
  ];
  const shapesByAreaId = new Map<number, MapVectorAreaShape[]>();
  for (const shape of mapLayer.vectorAreaShapes) {
    const areaId = resolveAreaId(shape.areaId);
    if (areaId === null) continue;
    const current = shapesByAreaId.get(areaId);
    if (current) current.push(shape);
    else shapesByAreaId.set(areaId, [shape]);
  }
  mapLayer.vectorAreaShapes = [...shapesByAreaId].flatMap(([areaId, shapes]) => {
    if (shapes.length === 1) {
      const shape = shapes[0]!;
      return [shape.areaId === areaId ? shape : { ...shape, areaId }];
    }
    return normalizeMapVectorAreaShapes(shapes.map((shape) => ({ ...shape, areaId })), tolerance);
  });
  return result.layers;
}

export function reconcileMapVectorBoundaries(
  layers: readonly MapVisualLayer[],
  changedAreaIds?: ReadonlySet<number>
): MapVisualLayer[] {
  const result = copyLayersForMapTopologyUpdate(layers);
  const mapLayer = result.mapLayer;
  if (!mapLayer || mapLayer.vectorBoundaries.length === 0 || mapLayer.vectorAreaShapes.length < 2) {
    return result.layers;
  }
  const shapeIndex = vectorAreaShapeIndex(mapLayer.vectorAreaShapes);
  const shapeSegments = new PackedRTree(mapLayer.vectorAreaShapes.filter(shape => !changedAreaIds || changedAreaIds.has(shape.areaId)).flatMap((shape) => shape.loops.flatMap((loop) =>
    loop.map((start, index) => {
      const end = loop[(index + 1) % loop.length]!;
      return { bounds: expandedSegmentBounds(start, end, VECTOR_JUNCTION_TOLERANCE), value: { start, end } };
    })
  )));
  const usedIds = new Set<string>();
  const reconciled = mapLayer.vectorBoundaries.flatMap((boundary) => {
    const junctions = indexJunctions(collectVectorShapeIntersections(boundary, shapeSegments));
    return reconcileVectorBoundary(insertBoundaryJunctions(boundary, junctions), shapeIndex);
  });
  const topologyJunctions = indexJunctions([
    ...collectOpenBoundaryEndpoints(reconciled),
    ...collectBoundaryIntersections(reconciled, reconciled, true)
  ]);
  const splitBoundaries = reconciled.flatMap((boundary) => {
    const withJunctions = insertBoundaryJunctions(boundary, topologyJunctions);
    return splitOpenBoundaryAtJunctions(withJunctions, topologyJunctions);
  });
  mapLayer.vectorBoundaries = coalesceMapVectorBoundaries(splitBoundaries, (mapLayer.sourceCoastVersion ?? 0) >= 9 ? 1e-7 : undefined).map((candidate) => ({
      ...candidate,
      id: uniqueVectorBoundaryId(candidate.id, usedIds)
    }));
  return result.layers;
}

function splitOpenBoundaryAtJunctions(
  boundary: MapVectorBoundary,
  junctions: PackedRTree<Point>
): MapVectorBoundary[] {
  if (boundary.closed || boundary.points.length < 3) return [boundary];
  const splitIndexes: number[] = [];
  for (let index = 1; index < boundary.points.length - 1; index += 1) {
    const point = boundary.points[index]!;
    if (junctions.search(expandedSegmentBounds(point, point, VECTOR_JUNCTION_TOLERANCE))
      .some((candidate) => samePoint(candidate, point))) splitIndexes.push(index);
  }
  if (splitIndexes.length === 0) return [boundary];
  const boundaries: MapVectorBoundary[] = [];
  let startIndex = 0;
  for (const endIndex of [...splitIndexes, boundary.points.length - 1]) {
    const points = boundary.points
      .slice(startIndex, endIndex + 1)
      .map((point) => ({ ...point }));
    if (points.length >= 2) {
      boundaries.push({
        ...boundary,
        id: boundaries.length === 0 ? boundary.id : `${boundary.id}::junction:${boundaries.length}`,
        points,
        bounds: pointsBounds(points),
        closed: false
      });
    }
    startIndex = endIndex;
  }
  return boundaries;
}

function collectVectorShapeIntersections(
  boundary: MapVectorBoundary,
  segmentIndex: PackedRTree<{ start: Point; end: Point }>
): Point[] {
  const intersections: Point[] = [];
  const boundarySegmentCount = boundary.closed ? boundary.points.length : boundary.points.length - 1;
  for (let boundaryIndex = 0; boundaryIndex < boundarySegmentCount; boundaryIndex += 1) {
    const boundarySegment = {
      start: boundary.points[boundaryIndex]!,
      end: boundary.points[(boundaryIndex + 1) % boundary.points.length]!
    };
    for (const segment of segmentIndex.search(expandedSegmentBounds(
      boundarySegment.start, boundarySegment.end, VECTOR_JUNCTION_TOLERANCE
    ))) {
      const intersection = vectorSegmentIntersection(boundarySegment, segment);
      if (intersection && !intersections.some((point) => samePoint(point, intersection))) intersections.push(intersection);
    }
  }
  return intersections;
}

function uniqueVectorBoundaryId(preferred: string, usedIds: Set<string>): string {
  if (!usedIds.has(preferred)) {
    usedIds.add(preferred);
    return preferred;
  }
  let suffix = 2;
  while (usedIds.has(`${preferred}::reconciled:${suffix}`)) suffix += 1;
  const id = `${preferred}::reconciled:${suffix}`;
  usedIds.add(id);
  return id;
}

function reconcileVectorBoundary(
  boundary: MapVectorBoundary,
  shapeIndex: PackedRTree<IndexedVectorAreaShape>
): MapVectorBoundary[] {
  const segmentCount = boundary.closed ? boundary.points.length : boundary.points.length - 1;
  if (segmentCount <= 0) return [];
  const segments: Array<ResolvedBoundarySegment | null> = [];
  for (let index = 0; index < segmentCount; index += 1) {
    const start = boundary.points[index]!;
    const end = boundary.points[(index + 1) % boundary.points.length]!;
    segments.push(resolveBoundarySegment(boundary, start, end, shapeIndex));
  }
  if (segments.every((segment) => segment === null)) return [];
  const keptCount = segments.reduce((count, segment) => count + (segment ? 1 : 0), 0);
  const first = segments[0];
  const uniformClosed = boundary.closed && keptCount === segmentCount && first && segments.every((segment) =>
    segment && segment.areaA === first.areaA && segment.areaB === first.areaB
  );
  if (uniformClosed) {
    return [{
      ...boundary,
      areaA: first.areaA,
      areaB: first.areaB
    }];
  }

  const runs = collectResolvedBoundaryRuns(segments);
  if (boundary.closed && runs.length > 1) mergeCircularBoundaryRuns(runs);
  return runs.map((run, index) => ({
    ...boundary,
    id: index === 0 ? boundary.id : `${boundary.id}::part:${index}`,
    areaA: run.areaA,
    areaB: run.areaB,
    points: run.points,
    bounds: pointsBounds(run.points),
    closed: false
  }));
}

function resolveBoundarySegment(
  boundary: MapVectorBoundary,
  start: Point,
  end: Point,
  shapeIndex: PackedRTree<IndexedVectorAreaShape>
): ResolvedBoundarySegment | null {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const length = Math.hypot(deltaX, deltaY);
  if (length <= VECTOR_JUNCTION_TOLERANCE) {
    return { start: { ...start }, end: { ...end }, areaA: boundary.areaA, areaB: boundary.areaB };
  }
  const offset = Math.min(0.05, length * 0.05);
  const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const normalX = -deltaY / length * offset;
  const normalY = deltaX / length * offset;
  const leftOwner = vectorAreaOwnerAtPoint(shapeIndex, { x: middle.x + normalX, y: middle.y + normalY });
  const rightOwner = vectorAreaOwnerAtPoint(shapeIndex, { x: middle.x - normalX, y: middle.y - normalY });
  if (leftOwner === undefined || rightOwner === undefined) {
    return { start: { ...start }, end: { ...end }, areaA: boundary.areaA, areaB: boundary.areaB };
  }
  if (leftOwner === rightOwner) return null;
  return { start: { ...start }, end: { ...end }, areaA: leftOwner, areaB: rightOwner };
}

function vectorAreaOwnerAtPoint(
  shapeIndex: PackedRTree<IndexedVectorAreaShape>,
  point: Point
): number | undefined {
  const owners = new Set<number>();
  const padding = VECTOR_JUNCTION_TOLERANCE;
  const matches = shapeIndex.search({
    x: point.x - padding,
    y: point.y - padding,
    width: padding * 2,
    height: padding * 2
  });
  for (const { shape } of matches) {
    if (pointInVectorAreaShape(point, shape)) owners.add(shape.areaId);
  }
  return owners.size === 1 ? owners.values().next().value : undefined;
}

const vectorLoopIndexes = new WeakMap<MapVectorAreaShape["loops"], PackedRTree<Point[]>>();

function pointInVectorAreaShape(point: Point, shape: MapVectorAreaShape): boolean {
  let loops = shape.loops;
  
  
  if (loops.length > 8) {
    let index = vectorLoopIndexes.get(loops);
    if (!index) {
      index = new PackedRTree(loops.map(loop => ({
        bounds: vectorShapeBounds({ areaId: shape.areaId, loops: [loop] }), value: loop
      })));
      vectorLoopIndexes.set(loops, index);
    }
    loops = index.search({ x: point.x, y: point.y, width: 0, height: 0 });
  }
  let inside = false;
  for (const loop of loops) {
    if (pointInPolygon(point, loop)) inside = !inside;
  }
  return inside;
}

const immutableLoopBounds = new WeakMap<readonly Point[], Rect>();

function vectorShapeBounds(shape: MapVectorAreaShape): Rect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const loop of shape.loops) {
    let bounds = immutableLoopBounds.get(loop);
    if (!bounds) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const point of loop) {
        left = Math.min(left, point.x); top = Math.min(top, point.y);
        right = Math.max(right, point.x); bottom = Math.max(bottom, point.y);
      }
      if (!Number.isFinite(left)) continue;
      bounds = { x: left, y: top, width: right - left, height: bottom - top };
      if (Object.isFrozen(loop)) immutableLoopBounds.set(loop, bounds);
    }
    minX = Math.min(minX, bounds.x); minY = Math.min(minY, bounds.y);
    maxX = Math.max(maxX, bounds.x + bounds.width); maxY = Math.max(maxY, bounds.y + bounds.height);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function collectResolvedBoundaryRuns(
  segments: readonly (ResolvedBoundarySegment | null)[]
): Array<{ areaA: number; areaB: number; points: Point[] }> {
  const runs: Array<{ areaA: number; areaB: number; points: Point[] }> = [];
  for (const segment of segments) {
    if (!segment) continue;
    const current = runs.at(-1);
    if (
      current &&
      current.areaA === segment.areaA &&
      current.areaB === segment.areaB &&
      samePoint(current.points.at(-1)!, segment.start)
    ) {
      appendDistinctPoint(current.points, segment.end);
      continue;
    }
    runs.push({
      areaA: segment.areaA,
      areaB: segment.areaB,
      points: [{ ...segment.start }, { ...segment.end }]
    });
  }
  return runs;
}

function mergeCircularBoundaryRuns(
  runs: Array<{ areaA: number; areaB: number; points: Point[] }>
): void {
  const first = runs[0];
  const last = runs.at(-1);
  if (!first || !last || first === last) return;
  if (
    first.areaA !== last.areaA ||
    first.areaB !== last.areaB ||
    !samePoint(last.points.at(-1)!, first.points[0]!)
  ) return;
  first.points = [...last.points.slice(0, -1), ...first.points];
  runs.pop();
}

interface PolygonRayIndex { minY: number; maxY: number; scale: number; buckets: number[][]; spanning: number[] }
const polygonRayIndexes = new WeakMap<readonly Point[], PolygonRayIndex>();

function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  if (polygon.length > 256) {
    let index = polygonRayIndexes.get(polygon);
    if (!index) {
      let minY = Infinity, maxY = -Infinity;
      for (const vertex of polygon) { minY = Math.min(minY, vertex.y); maxY = Math.max(maxY, vertex.y); }
      const count = Math.min(256, Math.max(8, Math.ceil(polygon.length / 128)));
      const scale = count / (maxY - minY || 1);
      const buckets = Array.from({ length: count }, () => [] as number[]), spanning: number[] = [];
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
        if (a.y === b.y) continue;
        const first = Math.max(0, Math.min(count - 1, Math.floor((Math.min(a.y, b.y) - minY) * scale)));
        const last = Math.max(0, Math.min(count - 1, Math.floor((Math.max(a.y, b.y) - minY) * scale)));
        
        if (last - first > 8) spanning.push(i);
        else for (let bucket = first; bucket <= last; bucket++) buckets[bucket]!.push(i);
      }
      index = { minY, maxY, scale, buckets, spanning };
      polygonRayIndexes.set(polygon, index);
    }
    if (point.y < index.minY || point.y > index.maxY) return false;
    let inside = false;
    const bucket = Math.min(index.buckets.length - 1, Math.floor((point.y - index.minY) * index.scale));
    for (const candidates of [index.buckets[bucket]!, index.spanning]) for (const i of candidates) {
      const start = polygon[i]!, end = polygon[(i + 1) % polygon.length]!;
      if ((start.y > point.y) !== (end.y > point.y)
        && point.x < (end.x - start.x) * (point.y - start.y) / (end.y - start.y) + start.x) inside = !inside;
    }
    return inside;
  }
  let inside = false;
  for (let current = 0, previous = polygon.length - 1; current < polygon.length; previous = current++) {
    const start = polygon[previous]!;
    const end = polygon[current]!;
    if ((start.y > point.y) === (end.y > point.y)) continue;
    const crossingX = (end.x - start.x) * (point.y - start.y) / (end.y - start.y) + start.x;
    if (point.x < crossingX) inside = !inside;
  }
  return inside;
}
