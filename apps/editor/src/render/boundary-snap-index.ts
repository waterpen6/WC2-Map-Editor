import { PackedRTree, type LineworkStroke, type MapDocument, type MapVectorBoundary, type Point } from "@wc2/domain";
import { intersectSegments } from '@wc2/render-primitives';
import {
  BOUNDARY_INSTANCE_STRIDE,
  type BoundaryInstanceGeometry
} from "./boundary-instance-geometry";
import { indexBoundaryGeometry, validBoundarySegment, visibleBoundaryRanges, type BoundarySpatialIndex } from "./boundary-geometry-batches";

export type BoundarySnapKind = "coast" | "land" | "sea" | "frame" | "topology" | "linework";

export interface BoundarySnap {
  point: Point;
  distance: number;
  kind: BoundarySnapKind;
  segmentIndex?: number;
  ratio?: number;
  sourcePath?: MapVectorBoundary;
  sourcePosition?: number;
}

interface IndexedBoundarySegment {
  start: Point;
  end: Point;
  kind: Exclude<BoundarySnapKind, "topology">;
}

type SnapMap = Pick<MapDocument, "width" | "height" | "wrapX"> & Partial<Pick<MapDocument, "visualLayers" | "areas">>;

export class BoundarySnapIndex {
  private readonly segments: IndexedBoundarySegment[] = [];
  private readonly index: PackedRTree<number>;
  private readonly groups: Array<{ source: Float32Array; base: number; kind: "coast" | "land" | "sea"; spatial: BoundarySpatialIndex }> = [];
  private geometryCount = 0;
  private readonly sourceIndex: PackedRTree<{ boundary: MapVectorBoundary; kind: BoundarySnapKind }>;

  constructor(
    map: SnapMap,
    geometry: BoundaryInstanceGeometry | null,
    lineworkStrokes: readonly LineworkStroke[] = []
  ) {
    const layer = map.visualLayers?.find(layer => layer.kind === 'map');
    this.sourceIndex = new PackedRTree((layer?.kind === 'map' ? layer.vectorBoundaries : []).map(boundary => {
      const a = map.areas?.[boundary.areaA]?.terrain, b = map.areas?.[boundary.areaB]?.terrain;
      return { bounds: boundary.bounds, value: { boundary, kind: (a && b && a === b ? a : 'coast') as BoundarySnapKind } };
    }));
    if (geometry) {
      for (const kind of ["coast", "land", "sea"] as const) {
        const source = geometry[kind];
        this.groups.push({ source, kind, base: this.geometryCount,
          spatial: geometry.spatial?.[kind] ?? indexBoundaryGeometry(source, map.width, map.height) });
        this.geometryCount += Math.floor((source.length + BOUNDARY_INSTANCE_STRIDE - 4) / BOUNDARY_INSTANCE_STRIDE);
      }
    }
    this.appendFrame(map);
    this.appendLinework(lineworkStrokes);
    this.index = new PackedRTree(this.segments.map((segment, value) => ({
      bounds: {
        x: Math.min(segment.start.x, segment.end.x),
        y: Math.min(segment.start.y, segment.end.y),
        width: Math.abs(segment.end.x - segment.start.x),
        height: Math.abs(segment.end.y - segment.start.y)
      },
      value
    })));
  }

  find(
    point: Point,
    tolerance: number,
    allowedKinds?: ReadonlySet<BoundarySnapKind>,
    exactSource = false
  ): BoundarySnap | null {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(tolerance) || tolerance <= 0) {
      return null;
    }
    const bounds = {
      x: point.x - tolerance,
      y: point.y - tolerance,
      width: tolerance * 2,
      height: tolerance * 2
    };
    let closest: BoundarySnap | null = null;
    let closestScore = Number.POSITIVE_INFINITY;
    
    
    for (const { boundary, kind } of exactSource ? this.sourceIndex.search(bounds) : []) {
      if (allowedKinds && !allowedKinds.has(kind)) continue;
      const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
      for (let i = 0; i < count; i++) {
        const projected = projectPointToBoundarySegmentWithRatio(point, boundary.points[i]!, boundary.points[(i + 1) % boundary.points.length]!);
        const distance = Math.hypot(projected.x - point.x, projected.y - point.y);
        if (distance > tolerance || distance >= closestScore) continue;
        closestScore = distance;
        closest = { point: { x: projected.x, y: projected.y }, distance, kind, sourcePath: boundary, sourcePosition: i + projected.ratio };
      }
    }
    const candidates = this.index.search(bounds).map((index) => index + this.geometryCount);
    for (const group of closest ? [] : this.groups) {
      if (allowedKinds && !allowedKinds.has(group.kind)) continue;
      for (const range of visibleBoundaryRanges(group.spatial.batches, bounds)) {
        for (let index = range.offset; index < range.offset + range.count; index++) {
          const segmentIndex = group.spatial.order[index]!;
          const offset = segmentIndex * BOUNDARY_INSTANCE_STRIDE;
          const x1 = group.source[offset]!, y1 = group.source[offset + 1]!;
          const x2 = group.source[offset + 2]!, y2 = group.source[offset + 3]!;
          
          if (Math.max(x1, x2) < bounds.x || Math.min(x1, x2) > bounds.x + bounds.width
            || Math.max(y1, y2) < bounds.y || Math.min(y1, y2) > bounds.y + bounds.height) continue;
          candidates.push(group.base + segmentIndex);
        }
      }
    }
    const endpointBonus = Math.max(0.35, tolerance * 0.18);
    for (const index of candidates) {
      const segment = this.segment(index);
      if (!segment || (allowedKinds && !allowedKinds.has(segment.kind))) continue;
      const projected = projectPointToBoundarySegmentWithRatio(point, segment.start, segment.end);
      let distance = Math.hypot(projected.x - point.x, projected.y - point.y);
      if (distance > tolerance) continue;
      
      const toStart = Math.hypot(point.x - segment.start.x, point.y - segment.start.y);
      const toEnd = Math.hypot(point.x - segment.end.x, point.y - segment.end.y);
      let snapPoint = { x: projected.x, y: projected.y };
      let ratio = projected.ratio;
      let score = distance;
      const preferEndpoint = segment.kind === "linework" || segment.kind === "frame";
      if (preferEndpoint && toStart <= tolerance && toStart <= toEnd && toStart - endpointBonus <= score) {
        snapPoint = { ...segment.start };
        ratio = 0;
        score = Math.max(0, toStart - endpointBonus);
      } else if (preferEndpoint && toEnd <= tolerance && toEnd - endpointBonus <= score) {
        snapPoint = { ...segment.end };
        ratio = 1;
        score = Math.max(0, toEnd - endpointBonus);
      }
      
      if (segment.kind === "linework") score -= Math.min(0.75, tolerance * 0.05);
      if (score >= closestScore) continue;
      closestScore = score;
      closest = {
        point: snapPoint,
        distance: Math.hypot(snapPoint.x - point.x, snapPoint.y - point.y),
        kind: segment.kind,
        segmentIndex: index,
        ratio
      };
    }
    return closest;
  }

  traceLocal(start: BoundarySnap, end: BoundarySnap): Point[] | null {
    const path = start.sourcePath;
    if (!path || !end.sourcePath || start.sourcePosition === undefined || end.sourcePosition === undefined) return null;
    if (path !== end.sourcePath) {
      if (path.closed || end.sourcePath.closed) return null;
      
      
      for (const from of [0, path.points.length - 1]) for (const to of [0, end.sourcePath.points.length - 1]) {
        const a = path.points[from]!, b = end.sourcePath.points[to]!;
        if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-7) continue;
        const before = this.traceLocal(start, { ...start, point: a, sourcePosition: from })!;
        const after = this.traceLocal({ ...end, point: b, sourcePosition: to }, end)!;
        const points = [...before, ...after.slice(1)];
        const length = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y), 0);
        if (length <= Math.hypot(start.point.x - end.point.x, start.point.y - end.point.y) * 2 + 1e-7) return points;
      }
      return null;
    }
    let from = start.sourcePosition, to = end.sourcePosition;
    const count = path.points.length;
    if (path.closed && Math.abs(to - from) > count / 2) { if (to < from) to += count; else from += count; }
    const points = [{ ...start.point }];
    if (from <= to) for (let i = Math.floor(from) + 1; i < to; i++) points.push({ ...path.points[i % count]! });
    else for (let i = Math.ceil(from) - 1; i > to; i--) points.push({ ...path.points[i % count]! });
    points.push({ ...end.point });
    return points;
  }

  connectLinework(start: Point, startSnap: BoundarySnap | null, end: Point, endSnap: BoundarySnap | null, tolerance: number): Point[] {
    const local = startSnap && endSnap ? this.traceLocal(startSnap, endSnap) : null;
    if (local) return local;
    const leave = (snap: BoundarySnap | null, point: Point): Point[] | null => {
      const path = snap?.sourcePath;
      if (!snap || !path) return null;
      let last: { ratio: number; snap: BoundarySnap } | undefined;
      const count = path.closed ? path.points.length : path.points.length - 1;
      for (let i = 0; i < count; i++) {
        const hit = intersectSegments(snap.point, point, path.points[i]!, path.points[(i + 1) % path.points.length]!, 1e-7);
        if (!hit || hit.ratioA <= 1e-7 || hit.ratioA <= (last?.ratio ?? 0)
          || Math.hypot(hit.point.x - snap.point.x, hit.point.y - snap.point.y) > tolerance) continue;
        last = { ratio: hit.ratioA, snap: { ...snap, point: hit.point, sourcePosition: i + hit.ratioB } };
      }
      if (!last) return null;
      const traced = this.traceLocal(snap, last.snap)!;
      const length = traced.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - traced[i]!.x, p.y - traced[i]!.y), 0);
      return length <= tolerance * 2 ? traced : null;
    };
    
    
    const before = leave(startSnap, end) ?? [start];
    const after = leave(endSnap, before.at(-1)!)?.reverse() ?? [end];
    return [...before, ...after];
  }

  trace(
    start: BoundarySnap,
    end: BoundarySnap,
    allowedKinds?: ReadonlySet<BoundarySnapKind>
  ): Point[] | null {
    const local = this.traceLocal(start, end);
    if (local) return local;
    if (
      start.segmentIndex === undefined || end.segmentIndex === undefined
      || start.ratio === undefined || end.ratio === undefined
    ) return null;
    const startSegment = this.segment(start.segmentIndex);
    const endSegment = this.segment(end.segmentIndex);
    if (!startSegment || !endSegment) return null;
    if (allowedKinds && (!allowedKinds.has(startSegment.kind) || !allowedKinds.has(endSegment.kind))) return null;

    const nodePoints: Point[] = [];
    const nodeIds = new Map<string, number>();
    const edges: Array<Array<{ to: number; cost: number }>> = [];
    const nodeFor = (point: Point): number => {
      const key = `${Math.round(point.x * 1000)}:${Math.round(point.y * 1000)}`;
      const existing = nodeIds.get(key);
      if (existing !== undefined) return existing;
      const id = nodePoints.length;
      nodeIds.set(key, id);
      nodePoints.push({ ...point });
      edges.push([]);
      return id;
    };
    const connect = (left: number, right: number, cost: number): void => {
      edges[left]!.push({ to: right, cost });
      edges[right]!.push({ to: left, cost });
    };
    for (let index = 0; index < this.geometryCount + this.segments.length; index++) {
      const segment = this.segment(index);
      if (!segment) continue;
      if (allowedKinds && !allowedKinds.has(segment.kind)) continue;
      const left = nodeFor(segment.start);
      const right = nodeFor(segment.end);
      connect(left, right, Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y));
    }
    const startNode = nodePoints.length;
    nodePoints.push({ ...start.point });
    edges.push([]);
    const endNode = nodePoints.length;
    nodePoints.push({ ...end.point });
    edges.push([]);
    connectProjectedNode(startNode, startSegment, start.ratio, nodeFor, connect);
    connectProjectedNode(endNode, endSegment, end.ratio, nodeFor, connect);
    if (start.segmentIndex === end.segmentIndex) {
      const segmentLength = Math.hypot(
        startSegment.end.x - startSegment.start.x,
        startSegment.end.y - startSegment.start.y
      );
      connect(startNode, endNode, Math.abs(start.ratio - end.ratio) * segmentLength);
    }

    const distances = new Float64Array(nodePoints.length);
    distances.fill(Number.POSITIVE_INFINITY);
    distances[startNode] = 0;
    const previous = new Int32Array(nodePoints.length);
    previous.fill(-1);
    const queue = new MinQueue();
    queue.push(startNode, 0);
    while (queue.size > 0) {
      const current = queue.pop();
      if (!current || current.cost !== distances[current.node]) continue;
      if (current.node === endNode) break;
      for (const edge of edges[current.node]!) {
        const nextCost = current.cost + edge.cost;
        if (nextCost >= distances[edge.to]!) continue;
        distances[edge.to] = nextCost;
        previous[edge.to] = current.node;
        queue.push(edge.to, nextCost);
      }
    }
    if (!Number.isFinite(distances[endNode])) return null;
    const reversed: Point[] = [];
    for (let node = endNode; node >= 0; node = previous[node]!) {
      reversed.push(nodePoints[node]!);
      if (node === startNode) break;
    }
    if (reversed.at(-1) !== nodePoints[startNode]) return null;
    reversed.reverse();
    return reversed.filter((point, index, points) => index === 0 || !samePoint(point, points[index - 1]!));
  }

  private appendLinework(strokes: readonly LineworkStroke[]): void {
    for (const stroke of strokes) {
      if (stroke.points.length < 2) continue;
      const count = stroke.closed ? stroke.points.length : stroke.points.length - 1;
      for (let index = 0; index < count; index += 1) {
        const start = stroke.points[index]!;
        const end = stroke.points[(index + 1) % stroke.points.length]!;
        if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) continue;
        if (start.x === end.x && start.y === end.y) continue;
        this.segments.push({
          start: { x: start.x, y: start.y },
          end: { x: end.x, y: end.y },
          kind: "linework"
        });
      }
    }
  }

  private segment(index: number): IndexedBoundarySegment | undefined {
    if (index >= this.geometryCount) return this.segments[index - this.geometryCount];
    for (const group of this.groups) {
      const offset = (index - group.base) * BOUNDARY_INSTANCE_STRIDE;
      if (offset < 0 || offset >= group.source.length) continue;
      const source = group.source;
      if (!validBoundarySegment(source, offset)) return undefined;
      return { kind: group.kind, start: { x: source[offset]!, y: source[offset + 1]! },
        end: { x: source[offset + 2]!, y: source[offset + 3]! } };
    }
  }

  private appendFrame(map: SnapMap): void {
    this.segments.push(
      { start: { x: 0, y: 0 }, end: { x: map.width, y: 0 }, kind: "frame" },
      { start: { x: map.width, y: map.height }, end: { x: 0, y: map.height }, kind: "frame" }
    );
    if (map.wrapX) return;
    this.segments.push(
      { start: { x: map.width, y: 0 }, end: { x: map.width, y: map.height }, kind: "frame" },
      { start: { x: 0, y: map.height }, end: { x: 0, y: 0 }, kind: "frame" }
    );
  }
}

export function boundarySnapTolerance(gridSize: number, zoom: number): number {
  const safeGridSize = Math.max(1e-4, Math.abs(gridSize));
  const safeZoom = Math.max(1e-6, Math.abs(zoom));
  return Math.min(safeGridSize * 48, Math.max(safeGridSize * 0.25, 18 / safeZoom));
}

export function projectPointToBoundarySegment(point: Point, start: Point, end: Point): Point {
  const projected = projectPointToBoundarySegmentWithRatio(point, start, end);
  return { x: projected.x, y: projected.y };
}

function projectPointToBoundarySegmentWithRatio(
  point: Point,
  start: Point,
  end: Point
): Point & { ratio: number } {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  if (lengthSquared <= 1e-12) return { ...start, ratio: 0 };
  const ratio = Math.max(0, Math.min(1,
    ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared
  ));
  return {
    x: start.x + deltaX * ratio,
    y: start.y + deltaY * ratio,
    ratio
  };
}

function connectProjectedNode(
  node: number,
  segment: IndexedBoundarySegment,
  ratio: number,
  nodeFor: (point: Point) => number,
  connect: (left: number, right: number, cost: number) => void
): void {
  const length = Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y);
  connect(node, nodeFor(segment.start), Math.max(0, Math.min(1, ratio)) * length);
  connect(node, nodeFor(segment.end), (1 - Math.max(0, Math.min(1, ratio))) * length);
}

class MinQueue {
  private readonly entries: Array<{ node: number; cost: number }> = [];

  get size(): number {
    return this.entries.length;
  }

  push(node: number, cost: number): void {
    const entry = { node, cost };
    this.entries.push(entry);
    let index = this.entries.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.entries[parent]!.cost <= cost) break;
      this.entries[index] = this.entries[parent]!;
      index = parent;
    }
    this.entries[index] = entry;
  }

  pop(): { node: number; cost: number } | null {
    const first = this.entries[0];
    const last = this.entries.pop();
    if (!first || !last) return first ?? null;
    if (this.entries.length === 0) return first;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= this.entries.length) break;
      const child = right < this.entries.length && this.entries[right]!.cost < this.entries[left]!.cost ? right : left;
      if (this.entries[child]!.cost >= last.cost) break;
      this.entries[index] = this.entries[child]!;
      index = child;
    }
    this.entries[index] = last;
    return first;
  }
}

function samePoint(left: Point, right: Point): boolean {
  return Math.hypot(left.x - right.x, left.y - right.y) <= 1e-6;
}
