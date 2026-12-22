import {
  createLineworkStroke,
  type LineworkStroke,
  type MapDocument,
  type Point
} from "@wc2/domain";
import {
  cloneStroke,
  collectMapReferencePaths,
  connectNearbyEndpoints,
  createReferenceSegments,
  dedupeOpenPoints,
  densifyPath,
  nearestProjection,
  pathLength,
  segmentsAreCollinear,
  segmentsMayIntersect,
  strokeReferencePath,
  type ReferencePath,
  type ReferenceProjection,
  type ReferenceSegment
} from "./linework-reference-geometry";
import {
  dedupePoints,
  intersectSegments,
  removeClosingDuplicate
} from "./path-geometry";

interface ReconciledPoints {
  points: Point[];
  changed: boolean;
  fullyFused: boolean;
}

interface ReconcileSettings {
  snapDistance: number;
  trimDistance: number;
  sampleDistance: number;
  minimumOverlap: number;
  minimumPointDistance: number;
}

export interface LineworkStrokeReconciliation {
  stroke: LineworkStroke | null;
  fullyFused: boolean;
}

export function reconcileLineworkStroke(
  map: MapDocument,
  stroke: LineworkStroke,
  referenceStrokes: readonly LineworkStroke[] = []
): LineworkStroke | null {
  return reconcileLineworkStrokeResult(map, stroke, referenceStrokes).stroke;
}

export function reconcileLineworkStrokeResult(
  map: MapDocument,
  stroke: LineworkStroke,
  referenceStrokes: readonly LineworkStroke[] = []
): LineworkStrokeReconciliation {
  const settings = createSettings(map);
  const mapPaths = collectMapReferencePaths(map, [stroke], settings.snapDistance);
  const paths = [
    ...mapPaths,
    ...referenceStrokes
      .filter((candidate) => candidate.id !== stroke.id)
      .map(strokeReferencePath)
  ];
  return reconcileStrokeResult(map, stroke, createReferenceSegments(paths), settings, true);
}

export function reconcileLineworkDraftStroke(
  map: MapDocument,
  stroke: LineworkStroke,
  referenceStrokes: readonly LineworkStroke[] = []
): LineworkStroke | null {
  const settings = createSettings(map);
  const nearbyStrokes = referenceStrokes.filter((candidate) =>
    candidate.id !== stroke.id && boundsMayInteract(stroke, candidate, settings.trimDistance)
  );
  if (nearbyStrokes.length === 0) return cloneStroke(stroke);
  return reconcileStroke(
    map,
    stroke,
    createReferenceSegments(nearbyStrokes.map(strokeReferencePath)),
    settings,
    true
  );
}

export function reconcileLineworkStrokes(
  map: MapDocument,
  strokes: readonly LineworkStroke[],
  coastline?: Parameters<typeof collectMapReferencePaths>[3]
): LineworkStroke[] {
  if (strokes.length === 0) return [];
  const settings = createSettings(map);
  const mapPaths = collectMapReferencePaths(map, strokes, settings.snapDistance, coastline);
  const mapSegments = createReferenceSegments(mapPaths);
  const connected = connectNearbyEndpoints(strokes, mapSegments, settings.snapDistance);
  const lineworkPaths = connected.map(strokeReferencePath);
  return connected.map((stroke, index) => {
    const referencePaths = [
      ...mapPaths,
      ...lineworkPaths.filter((_, candidateIndex) => candidateIndex !== index)
    ];
    return reconcileStroke(map, stroke, createReferenceSegments(referencePaths), settings, true) ?? cloneStroke(stroke);
  });
}

export function extractBoundaryAttachedStroke(
  ring: readonly Point[],
  boundaryLoops: readonly Point[][],
  gridSize: number
): Point[] | null {
  const source = removeClosingDuplicate(ring);
  if (source.length < 3 || boundaryLoops.length === 0) return null;
  const sampleDistance = Math.max(1, gridSize * 0.35);
  const tolerance = Math.max(0.5, gridSize * 0.18);
  const minimumAttachedLength = Math.max(3, gridSize * 0.85);
  const sampled = densifyPath(source, true, sampleDistance);
  const paths = boundaryLoops.map((points, index): ReferencePath => ({
    id: `boundary:${index}`,
    points: removeClosingDuplicate(points),
    closed: true
  }));
  const segments = createReferenceSegments(paths);
  const contacts = sampled.map((point) => nearestProjection(point, segments, tolerance));
  const run = longestCircularContactRun(sampled, contacts, minimumAttachedLength);
  if (!run || run.length >= sampled.length) return null;

  const startIndex = (run.start + run.length - 1) % sampled.length;
  const endIndex = run.start;
  const result: Point[] = [{ ...contacts[startIndex]!.point }];
  let index = (startIndex + 1) % sampled.length;
  while (index !== endIndex) {
    result.push({ ...sampled[index]! });
    index = (index + 1) % sampled.length;
  }
  result.push({ ...contacts[endIndex]!.point });
  const deduped = dedupePoints(result);
  return deduped.length >= 2 && pathLength(deduped, false) >= gridSize ? deduped : null;
}

function reconcileStroke(
  map: MapDocument,
  stroke: LineworkStroke,
  references: readonly ReferenceSegment[],
  settings: ReconcileSettings,
  preserveRedundant: boolean
): LineworkStroke | null {
  return reconcileStrokeResult(map, stroke, references, settings, preserveRedundant).stroke;
}

function reconcileStrokeResult(
  map: MapDocument,
  stroke: LineworkStroke,
  references: readonly ReferenceSegment[],
  settings: ReconcileSettings,
  preserveRedundant: boolean
): LineworkStrokeReconciliation {
  if (references.length === 0) return { stroke: cloneStroke(stroke), fullyFused: false };
  const source = removeClosingDuplicate(stroke.points);
  if (source.length < (stroke.closed ? 3 : 2)) return { stroke: null, fullyFused: false };
  const reconciled = stroke.closed
    ? reconcileClosedPoints(source, references, settings)
    : reconcileOpenPoints(source, references, settings);
  if (reconciled.fullyFused && !preserveRedundant) return { stroke: null, fullyFused: true };
  if (!reconciled.changed) {
    return { stroke: cloneStroke(stroke), fullyFused: reconciled.fullyFused };
  }
  const rebuilt = createLineworkStroke(map, reconciled.points, stroke.id, settings.minimumPointDistance);
  if (!rebuilt) {
    return {
      stroke: preserveRedundant ? cloneStroke(stroke) : null,
      fullyFused: reconciled.fullyFused
    };
  }
  rebuilt.closed = stroke.closed || rebuilt.closed;
  return { stroke: rebuilt, fullyFused: reconciled.fullyFused };
}

function boundsMayInteract(
  left: Pick<LineworkStroke, "bounds">,
  right: Pick<LineworkStroke, "bounds">,
  padding: number
): boolean {
  const leftRight = left.bounds.x + left.bounds.width;
  const leftBottom = left.bounds.y + left.bounds.height;
  const rightRight = right.bounds.x + right.bounds.width;
  const rightBottom = right.bounds.y + right.bounds.height;
  return left.bounds.x <= rightRight + padding
    && leftRight >= right.bounds.x - padding
    && left.bounds.y <= rightBottom + padding
    && leftBottom >= right.bounds.y - padding;
}

function reconcileClosedPoints(
  points: readonly Point[],
  references: readonly ReferenceSegment[],
  settings: ReconcileSettings
): ReconciledPoints {
  const sampled = densifyPath(points, true, settings.sampleDistance);
  return snapSustainedRuns(sampled, references, true, settings.snapDistance, settings.minimumOverlap);
}

function reconcileOpenPoints(
  points: readonly Point[],
  references: readonly ReferenceSegment[],
  settings: ReconcileSettings
): ReconciledPoints {
  let current = densifyPath(points, false, settings.sampleDistance);
  let changed = false;

  const trimmedStart = trimAtNearbyIntersection(current, references, settings.trimDistance);
  current = trimmedStart.points;
  changed ||= trimmedStart.changed;
  const trimmedEnd = trimAtNearbyIntersection([...current].reverse(), references, settings.trimDistance);
  current = trimmedEnd.points.reverse();
  changed ||= trimmedEnd.changed;
  if (current.length < 2) return { points: [], changed: true, fullyFused: true };

  const overlapStart = trimBoundaryOverlap(current, references, settings.snapDistance, settings.minimumOverlap);
  current = overlapStart.points;
  changed ||= overlapStart.changed;
  const overlapEnd = trimBoundaryOverlap([...current].reverse(), references, settings.snapDistance, settings.minimumOverlap);
  current = overlapEnd.points.reverse();
  changed ||= overlapEnd.changed;
  if (current.length < 2) return { points: [], changed: true, fullyFused: true };

  const snapped = snapSustainedRuns(current, references, false, settings.snapDistance, settings.minimumOverlap);
  current = snapped.points;
  changed ||= snapped.changed;
  if (snapped.fullyFused) return { points: current, changed: true, fullyFused: true };

  const firstProjection = nearestProjection(current[0]!, references, settings.snapDistance);
  if (firstProjection && firstProjection.distance > 1e-6) {
    current[0] = firstProjection.point;
    changed = true;
  }
  const lastIndex = current.length - 1;
  const lastProjection = nearestProjection(current[lastIndex]!, references, settings.snapDistance);
  if (lastProjection && lastProjection.distance > 1e-6) {
    current[lastIndex] = lastProjection.point;
    changed = true;
  }
  return { points: dedupePoints(current), changed, fullyFused: false };
}

function trimAtNearbyIntersection(
  points: readonly Point[],
  references: readonly ReferenceSegment[],
  maximumDistance: number
): { points: Point[]; changed: boolean } {
  let traversed = 0;
  let best: { segmentIndex: number; point: Point; distance: number } | null = null;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]!;
    const end = points[index]!;
    const segmentLength = Math.hypot(end.x - start.x, end.y - start.y);
    if (traversed > maximumDistance) break;
    for (const reference of references) {
      if (!segmentsMayIntersect(start, end, reference)) continue;
      if (segmentsAreCollinear(start, end, reference)) continue;
      const intersection = intersectSegments(start, end, reference.start, reference.end);
      if (!intersection) continue;
      const distance = traversed + segmentLength * intersection.ratioA;
      if (distance <= 1e-4 || distance > maximumDistance || distance >= (best?.distance ?? Number.POSITIVE_INFINITY)) continue;
      best = { segmentIndex: index, point: intersection.point, distance };
    }
    traversed += segmentLength;
  }
  if (!best) return { points: points.map((point) => ({ ...point })), changed: false };
  return {
    points: dedupeOpenPoints([best.point, ...points.slice(best.segmentIndex)]),
    changed: true
  };
}

function trimBoundaryOverlap(
  points: readonly Point[],
  references: readonly ReferenceSegment[],
  tolerance: number,
  minimumLength: number
): { points: Point[]; changed: boolean } {
  const projections: Array<ReferenceProjection | null> = [];
  let end = -1;
  for (let index = 0; index < points.length; index += 1) {
    const projection = nearestProjection(points[index]!, references, tolerance);
    projections.push(projection);
    if (!projection) break;
    end = index;
  }
  if (end < 1 || pathLength(points.slice(0, end + 1), false) < minimumLength) {
    return { points: points.map((point) => ({ ...point })), changed: false };
  }
  const indexes = Array.from({ length: end + 1 }, (_, index) => index);
  if (!isBoundaryAlignedRun(points, indexes, projections)) {
    return { points: points.map((point) => ({ ...point })), changed: false };
  }
  if (end === points.length - 1) {
    return { points: projections.map((projection) => ({ ...projection!.point })), changed: true };
  }
  return {
    points: dedupeOpenPoints([projections[end]!.point, ...points.slice(end + 1)]),
    changed: true
  };
}

function snapSustainedRuns(
  points: readonly Point[],
  references: readonly ReferenceSegment[],
  closed: boolean,
  tolerance: number,
  minimumLength: number
): ReconciledPoints {
  const projections = points.map((point) => nearestProjection(point, references, tolerance));
  const result = points.map((point) => ({ ...point }));
  const runs = collectContactRuns(points, projections, closed);
  let changed = false;
  let fusedCount = 0;
  for (const run of runs) {
    if (run.length < 2 || run.pathLength < minimumLength) continue;
    if (!isBoundaryAlignedRun(points, run.indexes, projections)) continue;
    for (const index of run.indexes) {
      result[index] = { ...projections[index]!.point };
      fusedCount += 1;
    }
    changed = true;
  }
  return {
    points: closed ? dedupePoints(result) : dedupeOpenPoints(result),
    changed,
    fullyFused: fusedCount === points.length && points.length > 0
  };
}

function collectContactRuns(
  points: readonly Point[],
  projections: readonly (ReferenceProjection | null)[],
  closed: boolean
): Array<{ indexes: number[]; length: number; pathLength: number }> {
  if (points.length === 0) return [];
  if (!closed) return collectLinearContactRuns(points, projections, [...points.keys()]);
  const firstGap = projections.findIndex((projection) => !projection);
  if (firstGap < 0) {
    return [{ indexes: [...points.keys()], length: points.length, pathLength: pathLength(points, true) }];
  }
  const indexes = Array.from({ length: points.length }, (_, offset) => (firstGap + 1 + offset) % points.length);
  return collectLinearContactRuns(points, projections, indexes);
}

function collectLinearContactRuns(
  points: readonly Point[],
  projections: readonly (ReferenceProjection | null)[],
  indexes: readonly number[]
): Array<{ indexes: number[]; length: number; pathLength: number }> {
  const runs: Array<{ indexes: number[]; length: number; pathLength: number }> = [];
  let active: number[] = [];
  const flush = (): void => {
    if (active.length === 0) return;
    let length = 0;
    for (let index = 1; index < active.length; index += 1) {
      const start = points[active[index - 1]!]!;
      const end = points[active[index]!]!;
      length += Math.hypot(end.x - start.x, end.y - start.y);
    }
    runs.push({ indexes: active, length: active.length, pathLength: length });
    active = [];
  };
  for (const index of indexes) {
    if (projections[index]) active.push(index);
    else flush();
  }
  flush();
  return runs;
}

function isBoundaryAlignedRun(
  points: readonly Point[],
  indexes: readonly number[],
  projections: readonly (ReferenceProjection | null)[]
): boolean {
  let sourceLength = 0;
  let projectedLength = 0;
  for (let offset = 1; offset < indexes.length; offset += 1) {
    const previousIndex = indexes[offset - 1]!;
    const currentIndex = indexes[offset]!;
    const sourceStart = points[previousIndex]!;
    const sourceEnd = points[currentIndex]!;
    const projectedStart = projections[previousIndex];
    const projectedEnd = projections[currentIndex];
    if (!projectedStart || !projectedEnd) return false;
    sourceLength += Math.hypot(sourceEnd.x - sourceStart.x, sourceEnd.y - sourceStart.y);
    projectedLength += Math.hypot(
      projectedEnd.point.x - projectedStart.point.x,
      projectedEnd.point.y - projectedStart.point.y
    );
  }
  return sourceLength > 1e-6 && projectedLength / sourceLength >= 0.8;
}

function longestCircularContactRun(
  points: readonly Point[],
  contacts: readonly (ReferenceProjection | null)[],
  minimumLength: number
): { start: number; length: number } | null {
  let best: { start: number; length: number; pathLength: number } | null = null;
  for (let start = 0; start < contacts.length; start += 1) {
    const contact = contacts[start];
    const previous = contacts[(start - 1 + contacts.length) % contacts.length];
    if (!contact || previous?.pathId === contact.pathId) continue;
    let length = 1;
    let pathDistance = 0;
    while (length < contacts.length) {
      const index = (start + length) % contacts.length;
      if (contacts[index]?.pathId !== contact.pathId) break;
      const previousIndex = (index - 1 + contacts.length) % contacts.length;
      pathDistance += Math.hypot(
        points[index]!.x - points[previousIndex]!.x,
        points[index]!.y - points[previousIndex]!.y
      );
      length += 1;
    }
    if (pathDistance < minimumLength || pathDistance <= (best?.pathLength ?? -1)) continue;
    best = { start, length, pathLength: pathDistance };
  }
  return best ? { start: best.start, length: best.length } : null;
}

function createSettings(map: Pick<MapDocument, "gridSize">): ReconcileSettings {
  const snapDistance = Math.max(2, map.gridSize * 1.25);
  return {
    snapDistance,
    trimDistance: Math.max(map.gridSize * 3, snapDistance * 2.5),
    sampleDistance: Math.max(1, map.gridSize * 0.35),
    minimumOverlap: Math.max(3, map.gridSize * 0.8),
    minimumPointDistance: Math.max(0.35, map.gridSize * 0.12)
  };
}
