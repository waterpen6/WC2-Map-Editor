import {
  findBoundaryAtPoint,
  countAreaCells,
  shouldAutoCloseSplitStroke,
  type AreaSplitResult,
  type LineworkFillResult,
  type LineworkStroke,
  type MapDocument,
  type MapVectorAreaShape,
  type MapVectorBoundary,
  type Point
} from "@wc2/domain";
import { createSmoothedAreaBoundaryLoops } from "./area-boundaries";
import { extractBoundaryAttachedStroke, reconcileLineworkStrokes } from "./linework-snapping";
import { dedupePoints, pointsBounds } from "./path-geometry";
import { createAreaSplitVectorTopology } from "./vector-area-split";

type SuccessfulAreaSplit = Extract<AreaSplitResult, { ok: true }>;

export interface LineworkFillVectorTopology {
  boundaries: MapVectorBoundary[];
  shapes: MapVectorAreaShape[];
}

export interface LineworkGenerationPath {
  points: Point[];
  strokeIds: string[];
  closed: boolean;
  autoClosed: boolean;
  autoRouted: boolean;
}

export function createLineworkGenerationPaths(
  map: MapDocument,
  strokes: readonly LineworkStroke[]
): LineworkGenerationPath[] {
  return createReconciledLineworkGenerationPaths(map, reconcileLineworkStrokes(map, strokes));
}

export function createReconciledLineworkGenerationPaths(
  map: MapDocument,
  strokes: readonly LineworkStroke[]
): LineworkGenerationPath[] {
  const tolerance = Math.max(2, map.gridSize * 1.25);
  const contours = collectLineworkContourSources(strokes, tolerance);
  const closed = contours.closed.map((contour): LineworkGenerationPath => ({
    points: closePath(contour.points),
    strokeIds: contour.strokeIds,
    closed: true,
    autoClosed: false,
    autoRouted: false
  }));
  const open = contours.open.map(({ points, strokeIds }): LineworkGenerationPath => {
    const first = points[0]!;
    const last = points.at(-1)!;
    const boundaryTolerance = map.gridSize * 1.5;
    const firstTouchesBoundary = pointTouchesBoundary(map, first, boundaryTolerance);
    const lastTouchesBoundary = pointTouchesBoundary(map, last, boundaryTolerance);
    if (firstTouchesBoundary || lastTouchesBoundary) {
      return {
        points: points.map((point) => ({ ...point })),
        strokeIds,
        closed: false,
        autoClosed: false,
        autoRouted: true
      };
    }
    if (!shouldAutoCloseSplitStroke(points, map.gridSize)) {
      return {
        points: points.map((point) => ({ ...point })),
        strokeIds,
        closed: false,
        autoClosed: false,
        autoRouted: true
      };
    }
    return {
      points: closePath(points),
      strokeIds,
      closed: true,
      autoClosed: true,
      autoRouted: false
    };
  });
  return [...closed, ...open];
}

export function createLineworkFillVectorTopology(
  map: MapDocument,
  point: Point,
  fill: Extract<LineworkFillResult, { ok: true }>,
  strokes: readonly LineworkStroke[],
  boundaryId: string,
  coastline?: Parameters<typeof createSmoothedAreaBoundaryLoops>[3]
): LineworkFillVectorTopology | null {
  if (fill.reusesExistingArea || fill.usedStrokeIds.length === 0) return null;
  const usedIds = new Set(fill.usedStrokeIds);
  const usedStrokes = strokes.filter((stroke) => usedIds.has(stroke.id));
  const contours = collectLineworkContours(usedStrokes, Math.max(1, map.gridSize * 0.25));
  const sourceAreaId = fill.inheritFromAreaId;
  const changedAreaIds = new Set(fill.changes.map((change) => change.before).filter((areaId) => areaId >= 0));
  const sourceIsPreserved = sourceAreaId !== undefined &&
    changedAreaIds.size === 1 &&
    changedAreaIds.has(sourceAreaId) &&
    fill.changes.filter((change) => change.before === sourceAreaId).length < countAreaCells(map, sourceAreaId);

  if (contours.closed.length === 0) {
    if (!sourceIsPreserved || contours.open.length !== 1 || sourceAreaId === undefined) return null;
    const split: SuccessfulAreaSplit = {
      ok: true,
      changes: fill.changes,
      sourceAreaId,
      newAreaId: fill.targetAreaId,
      closed: false,
      points: contours.open[0]!
    };
    const topology = createAreaSplitVectorTopology(map, split, boundaryId, coastline);
    return topology ? { boundaries: [topology.boundary], shapes: topology.shapes } : null;
  }
  if (contours.open.length > 0) return null;
  
  if (fill.touchesAreaBoundary) return null;

  const rings = contours.closed.map((ring) => ring.map((entry) => ({ ...entry })));
  const fillIsInside = pointInLoops(point, rings);
  if (sourceIsPreserved && sourceAreaId !== undefined) {
    const sourceLoops = createSmoothedAreaBoundaryLoops(map, 2, [sourceAreaId], coastline)
      .get(sourceAreaId)
      ?.map((loop) => loop.points.map((entry) => ({ ...entry }))) ?? [];
    if (sourceLoops.length === 0) return null;
    const attachedStroke = rings.length === 1
      ? extractBoundaryAttachedStroke(rings[0]!, sourceLoops, map.gridSize)
      : null;
    if (attachedStroke) {
      const split: SuccessfulAreaSplit = {
        ok: true,
        changes: fill.changes,
        sourceAreaId,
        newAreaId: fill.targetAreaId,
        closed: false,
        points: attachedStroke
      };
      const topology = createAreaSplitVectorTopology(map, split, boundaryId, coastline);
      if (topology) return { boundaries: [topology.boundary], shapes: topology.shapes };
    }
    const toggledLoops = [...sourceLoops, ...cloneLoops(rings)];
    return {
      boundaries: createFillBoundaries(boundaryId, sourceAreaId, fill.targetAreaId, rings),
      shapes: fillIsInside
        ? [
            { areaId: sourceAreaId, loops: toggledLoops },
            { areaId: fill.targetAreaId, loops: cloneLoops(rings) }
          ]
        : [
            { areaId: sourceAreaId, loops: cloneLoops(rings) },
            { areaId: fill.targetAreaId, loops: toggledLoops }
          ]
    };
  }

  const outsideAreaId = representativeOutsideArea(map, fill.changes);
  const targetLoops = fillIsInside
    ? cloneLoops(rings)
    : [mapFrame(map), ...cloneLoops(rings)];
  return {
    boundaries: createFillBoundaries(boundaryId, fill.targetAreaId, outsideAreaId, rings),
    shapes: [{ areaId: fill.targetAreaId, loops: targetLoops }]
  };
}

function createFillBoundaries(
  id: string,
  areaA: number,
  areaB: number,
  rings: readonly Point[][]
): MapVectorBoundary[] {
  return rings.map((ring, index) => ({
    id: rings.length === 1 ? id : `${id}-${index + 1}`,
    areaA,
    areaB,
    points: ring.map((point) => ({ ...point })),
    bounds: pointsBounds(ring),
    closed: true
  }));
}

export function collectLineworkContours(
  strokes: readonly LineworkStroke[],
  connectionTolerance: number
): { closed: Point[][]; open: Point[][] } {
  const contours = collectLineworkContourSources(strokes, connectionTolerance);
  return {
    closed: contours.closed.map((contour) => contour.points),
    open: contours.open.map((contour) => contour.points)
  };
}

interface LineworkContour {
  points: Point[];
  strokeIds: string[];
}

function collectLineworkContourSources(
  strokes: readonly LineworkStroke[],
  connectionTolerance: number
): { closed: LineworkContour[]; open: LineworkContour[] } {
  const closed: LineworkContour[] = [];
  const pending: LineworkContour[] = [];
  for (const stroke of strokes) {
    const points = dedupePoints(stroke.points);
    if (points.length < 2) continue;
    const first = points[0]!;
    const last = points.at(-1)!;
    if (points.length >= 3 && (stroke.closed || Math.hypot(last.x - first.x, last.y - first.y) <= connectionTolerance)) {
      closed.push({ points, strokeIds: [stroke.id] });
    } else {
      pending.push({ points, strokeIds: [stroke.id] });
    }
  }

  const open: LineworkContour[] = [];
  while (pending.length > 0) {
    let chain = pending.shift()!;
    while (pending.length > 0) {
      const first = chain.points[0]!;
      const last = chain.points.at(-1)!;
      if (chain.points.length >= 3 && Math.hypot(last.x - first.x, last.y - first.y) <= connectionTolerance) break;
      const connection = closestChainConnection(chain.points, pending);
      if (!connection || connection.distance > connectionTolerance) break;
      const candidate = pending.splice(connection.index, 1)[0]!;
      chain = {
        points: connectChains(chain.points, candidate.points, connection.mode),
        strokeIds: [...chain.strokeIds, ...candidate.strokeIds]
      };
    }
    const first = chain.points[0]!;
    const last = chain.points.at(-1)!;
    if (chain.points.length >= 3 && Math.hypot(last.x - first.x, last.y - first.y) <= connectionTolerance) {
      closed.push({ ...chain, points: dedupePoints(chain.points) });
    } else {
      open.push({ ...chain, points: dedupePoints(chain.points) });
    }
  }
  return { closed, open };
}

type ChainConnectionMode = "append" | "append-reversed" | "prepend" | "prepend-reversed";

function closestChainConnection(
  chain: readonly Point[],
  candidates: readonly LineworkContour[]
): { index: number; mode: ChainConnectionMode; distance: number } | null {
  const start = chain[0]!;
  const end = chain.at(-1)!;
  let best: { index: number; mode: ChainConnectionMode; distance: number } | null = null;
  const consider = (index: number, mode: ChainConnectionMode, left: Point, right: Point): void => {
    const distance = Math.hypot(left.x - right.x, left.y - right.y);
    if (distance >= (best?.distance ?? Number.POSITIVE_INFINITY)) return;
    best = { index, mode, distance };
  };
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!.points;
    const candidateStart = candidate[0]!;
    const candidateEnd = candidate.at(-1)!;
    consider(index, "append", end, candidateStart);
    consider(index, "append-reversed", end, candidateEnd);
    consider(index, "prepend", start, candidateEnd);
    consider(index, "prepend-reversed", start, candidateStart);
  }
  return best;
}

function connectChains(
  chain: readonly Point[],
  candidate: readonly Point[],
  mode: ChainConnectionMode
): Point[] {
  if (mode === "append") return dedupeConsecutivePoints([...chain, ...candidate]);
  if (mode === "append-reversed") return dedupeConsecutivePoints([...chain, ...[...candidate].reverse()]);
  if (mode === "prepend") return dedupeConsecutivePoints([...candidate, ...chain]);
  return dedupeConsecutivePoints([...candidate].reverse().concat(chain));
}

function dedupeConsecutivePoints(points: readonly Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) <= 1e-6) continue;
    result.push({ ...point });
  }
  return result;
}

function pointInLoops(point: Point, loops: readonly Point[][]): boolean {
  let inside = false;
  for (const loop of loops) if (pointInPolygon(point, loop)) inside = !inside;
  return inside;
}

function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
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

function cloneLoops(loops: readonly Point[][]): Point[][] {
  return loops.map((loop) => loop.map((point) => ({ ...point })));
}

function mapFrame(map: Pick<MapDocument, "width" | "height">): Point[] {
  return [
    { x: 0, y: 0 },
    { x: map.width, y: 0 },
    { x: map.width, y: map.height },
    { x: 0, y: map.height }
  ];
}

function representativeOutsideArea(map: MapDocument, changes: readonly { index: number }[]): number {
  const changed = new Set(changes.map((change) => change.index));
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const counts = new Map<number, number>();
  const add = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= gridWidth || y >= gridHeight) return;
    const index = y * gridWidth + x;
    if (changed.has(index)) return;
    const areaId = map.areaIds[index] ?? -1;
    if (areaId >= 0) counts.set(areaId, (counts.get(areaId) ?? 0) + 1);
  };
  for (const { index } of changes) {
    const x = index % gridWidth;
    const y = Math.floor(index / gridWidth);
    add(x - 1, y);
    add(x + 1, y);
    add(x, y - 1);
    add(x, y + 1);
  }
  return [...counts].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0]?.[0] ?? -1;
}

function pointTouchesBoundary(map: MapDocument, point: Point, tolerance: number): boolean {
  const touchesFrame = point.y <= tolerance || map.height - point.y <= tolerance || (
    !map.wrapX && (point.x <= tolerance || map.width - point.x <= tolerance)
  );
  return touchesFrame || Boolean(findBoundaryAtPoint(map, point, tolerance));
}

function closePath(points: readonly Point[]): Point[] {
  const result = points.map((point) => ({ ...point }));
  const first = result[0];
  const last = result.at(-1);
  if (first && last && Math.hypot(last.x - first.x, last.y - first.y) > 1e-6) {
    result.push({ ...first });
  }
  return result;
}
