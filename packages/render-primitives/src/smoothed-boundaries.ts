import { NATIVE_GRID_SIZE, simplifyLineworkPoints, type MapVectorBoundary, type Point, type Rect } from "@wc2/domain";
import type { MapBoundaryKind, MapBoundaryPaths } from "./map-boundaries";
import { smoothGeneratedBoundary, sampleRasterBoundary } from './generated-boundary-smoothing';

export interface BoundarySegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: MapBoundaryKind;
}

export interface BoundaryPolyline {
  points: Point[];
  closed: boolean;
  source?: {
    points: readonly Point[];
    distances: Float64Array;
    positions: Float64Array;
  };
}

export type BoundaryPolylines = Record<MapBoundaryKind, BoundaryPolyline[]>;

export interface SmoothedBoundaryOptions {
  iterations?: number;
  coastIterations?: number;
  internalIterations?: number;
  internalGridSize?: number;
  coastGridSize?: number;
  transform?: (point: Point) => Point;
  fixedJunctions?: readonly Point[];
}

type BoundaryPointKey = number | string;

interface PathWriter {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
}

const BOUNDARY_KINDS: MapBoundaryKind[] = ["coast", "land", "sea"];



export function vectorBoundaryJunctions(boundaries: readonly MapVectorBoundary[], bounds?: Rect): Point[] {
  const points: Point[] = [];
  for (const boundary of boundaries) {
    if (boundary.closed || boundary.points.length < 2) continue;
    for (const point of [boundary.points[0]!, boundary.points.at(-1)!]) {
      if (!bounds || point.x >= bounds.x && point.x <= bounds.x + bounds.width && point.y >= bounds.y && point.y <= bounds.y + bounds.height) points.push(point);
    }
  }
  return points;
}

export function traceBoundaryPolylines(segments: readonly BoundarySegment[], fixedJunctions: readonly Point[] = []): BoundaryPolylines {
  const fixed = new Set(fixedJunctions.map(point => pointKey(point.x, point.y)));
  return {
    coast: traceKind(segments.filter((segment) => segment.kind === "coast"), fixed),
    land: traceKind(segments.filter((segment) => segment.kind === "land"), fixed),
    sea: traceKind(segments.filter((segment) => segment.kind === "sea"), fixed)
  };
}

export function smoothBoundaryPolyline(
  points: readonly Point[],
  iterations = 2,
  closed = false
): Point[] {
  if (points.length < 3 || iterations <= 0) return points.map((point) => ({ ...point }));
  let current = points.map((point) => ({ ...point }));
  const count = Math.min(3, Math.floor(iterations));
  for (let iteration = 0; iteration < count; iteration += 1) {
    const next: Point[] = [];
    if (!closed) next.push(current[0]!);
    const pairCount = closed ? current.length : current.length - 1;
    for (let index = 0; index < pairCount; index += 1) {
      const left = current[index]!;
      const right = current[(index + 1) % current.length]!;
      next.push(mix(left, right, 0.25), mix(left, right, 0.75));
    }
    if (!closed) next.push(current.at(-1)!);
    current = next;
  }
  return current;
}

export function createSmoothedBoundaryPaths(
  segments: readonly BoundarySegment[],
  options: SmoothedBoundaryOptions = {}
): MapBoundaryPaths {
  const paths: MapBoundaryPaths = { coast: new Path2D(), land: new Path2D(), sea: new Path2D() };
  appendSmoothedBoundaries(segments, paths, options);
  return paths;
}

export function createSmoothedBoundaryPolylines(
  segments: readonly BoundarySegment[],
  options: SmoothedBoundaryOptions = {}
): BoundaryPolylines {
  const source = traceBoundaryPolylines(segments, options.fixedJunctions);
  const result: BoundaryPolylines = { coast: [], land: [], sea: [] };
  for (const kind of BOUNDARY_KINDS) {
    const configured = kind === "coast"
      ? options.coastIterations ?? options.iterations ?? 2
      : options.internalIterations ?? options.iterations ?? 0;
    const iterations = Math.max(0, Math.min(3, Math.floor(configured)));
    result[kind] = source[kind].map((polyline) => {
      const sourcePoints = collapseBoundaryPolyline(kind === "coast"
        ? canonicalCoastlinePoints(polyline.points, polyline.closed) : polyline.points, polyline.closed);
      if (kind === "coast") return smoothRasterCoast(sourcePoints, iterations, polyline.closed, options.coastGridSize ?? NATIVE_GRID_SIZE);
      return {
        closed: polyline.closed,
        points: collapseBoundaryPolyline(smoothGeneratedBoundary(
          sampleRasterBoundary(sourcePoints, polyline.closed, options.internalGridSize ?? NATIVE_GRID_SIZE),
          polyline.closed, options.internalGridSize ?? NATIVE_GRID_SIZE,
          options.internalGridSize ?? NATIVE_GRID_SIZE, iterations), polyline.closed)
      };
    });
  }
  return result;
}

function canonicalCoastlinePoints(points: readonly Point[], closed: boolean): readonly Point[] {
  if (points.length < 2) return points;
  const compare = (a: Point, b: Point) => a.y - b.y || a.x - b.x;
  if (!closed) return compare(points[0]!, points.at(-1)!) <= 0 ? points : [...points].reverse();
  let start = 0;
  for (let i = 1; i < points.length; i++) if (compare(points[i]!, points[start]!) < 0) start = i;
  const step = compare(points[(start + 1) % points.length]!, points[(start + points.length - 1) % points.length]!) <= 0 ? 1 : -1;
  
  
  return Array.from({ length: points.length }, (_, i) => points[(start + step * i + points.length) % points.length]!);
}

function smoothRasterCoast(points: readonly Point[], iterations: number, closed: boolean, grid: number): BoundaryPolyline {
  const distances = new Float64Array(points.length + 1);
  for (let i = 0; i < points.length; i++) {
    const next = points[(i + 1) % points.length]!;
    distances[i + 1] = distances[i]! + (closed || i + 1 < points.length ? Math.hypot(next.x - points[i]!.x, next.y - points[i]!.y) : 0);
  }
  const total = distances[points.length]!;
  type CoastPoint = Point & { position: number };
  const finish = (tracked: readonly CoastPoint[]): BoundaryPolyline => {
    const reduced = collapseBoundaryPolyline(tracked, closed);
    return { closed, points: reduced.map(({ x, y }) => ({ x, y })),
      source: { points, distances, positions: Float64Array.from(reduced, point => point.position) } };
  };
  if (iterations === 0 || points.length < 3) return finish(points.map((point, i) => ({ ...point, position: distances[i]! })));
  const scale = coastalSampleSpacing(points, closed, grid);
  const ring = closed ? [...points, points[0]!] : points;
  let simplified = simplifyLineworkPoints(ring, scale * 0.7);
  if (closed) simplified.pop();
  
  if (closed && (simplified.length < 3 || signedArea(simplified) * signedArea(points) <= 0
    || Math.abs(signedArea(simplified)) < Math.abs(signedArea(points)) * 0.7)) {
    simplified = points.map(point => ({ ...point }));
  }
  let cursor = 0;
  let current: CoastPoint[] = simplified.map(point => {
    while (cursor < points.length - 1 && (points[cursor]!.x !== point.x || points[cursor]!.y !== point.y)) cursor++;
    return { ...point, position: distances[cursor]! };
  });
  for (let pass = 0; pass < iterations; pass++) {
    const next: CoastPoint[] = [];
    if (!closed) next.push(current[0]!);
    const pairs = closed ? current.length : current.length - 1;
    for (let index = 0; index < pairs; index++) {
      const left = current[index]!;
      const right = current[(index + 1) % current.length]!;
      const length = Math.hypot(right.x - left.x, right.y - left.y);
      
      const ratio = length > 0 ? Math.min(0.25, scale * 0.75 / (2 ** pass * length)) : 0;
      const endPosition = right.position + (closed && index + 1 === current.length ? total : 0);
      for (const amount of [ratio, 1 - ratio]) next.push({ ...mix(left, right, amount),
        position: left.position + (endPosition - left.position) * amount });
    }
    if (!closed) next.push(current.at(-1)!);
    current = next;
  }
  return finish(current);
}

function coastalSampleSpacing(points: readonly Point[], closed: boolean, grid: number): number {
  
  
  const histogram = new Uint32Array(16);
  let samples = 0;
  const count = closed ? points.length : points.length - 1;
  for (let index = 0; index < count; index++) {
    const a = points[index]!, b = points[(index + 1) % points.length]!;
    const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
    if (Math.min(dx, dy) > 1e-4) continue;
    const cells = Math.max(dx, dy) / grid;
    if (cells < 0.75 || cells > histogram.length) continue;
    histogram[Math.min(histogram.length - 1, Math.floor(cells))]!++;
    samples++;
  }
  if (samples < 8) return grid;
  let cumulative = 0;
  for (let index = 0; index < histogram.length; index++) {
    cumulative += histogram[index]!;
    if (cumulative >= samples * 0.35) return grid * (index + 1);
  }
  return grid;
}

function signedArea(points: readonly Point[]): number {
  const origin = points[0]!;
  let area = 0;
  for (let index = 1; index + 1 < points.length; index++) {
    const left = points[index]!, right = points[index + 1]!;
    area += (left.x - origin.x) * (right.y - origin.y) - (right.x - origin.x) * (left.y - origin.y);
  }
  return area * 0.5;
}

function appendSmoothedBoundaries(
  segments: readonly BoundarySegment[],
  paths: Record<MapBoundaryKind, PathWriter>,
  options: SmoothedBoundaryOptions
): void {
  const polylines = createSmoothedBoundaryPolylines(segments, options);
  const transform = options.transform ?? ((point: Point) => point);
  for (const kind of BOUNDARY_KINDS) {
    for (const polyline of polylines[kind]) {
      appendPolyline(paths[kind], polyline.points, polyline.closed, transform);
    }
  }
}

function traceKind(segments: readonly BoundarySegment[], fixed: ReadonlySet<BoundaryPointKey>): BoundaryPolyline[] {
  const capacity = segments.length * 2;
  const nodes = new Map<BoundaryPointKey, number>();
  const xs = new Float64Array(capacity), ys = new Float64Array(capacity);
  const degree = new Uint32Array(capacity);
  const junction = new Uint8Array(capacity);
  const first = new Int32Array(capacity), last = new Int32Array(capacity);
  const next = new Int32Array(capacity).fill(-1), endpoints = new Int32Array(capacity);
  const add = (x: number, y: number, endpoint: number): void => {
    const key = pointKey(x, y);
    let node = nodes.get(key);
    if (node === undefined) {
      node = nodes.size; nodes.set(key, node);
      xs[node] = x; ys[node] = y; first[node] = endpoint;
      junction[node] = Number(fixed.has(key));
    } else next[last[node]!] = endpoint;
    last[node] = endpoint; degree[node]!++; endpoints[endpoint] = node;
  };
  for (let edge = 0; edge < segments.length; edge++) {
    const segment = segments[edge]!;
    add(segment.x1, segment.y1, edge * 2); add(segment.x2, segment.y2, edge * 2 + 1);
  }
  const used = new Uint8Array(segments.length);
  const result: BoundaryPolyline[] = [];
  const trace = (firstEdge: number, firstNode: number): BoundaryPolyline => {
    const points: Point[] = [{ x: xs[firstNode]!, y: ys[firstNode]! }];
    let edge = firstEdge, node = firstNode;
    while (!used[edge]) {
      used[edge] = 1;
      const target = endpoints[edge * 2] === node ? endpoints[edge * 2 + 1]! : endpoints[edge * 2]!;
      if (target === firstNode) return { points, closed: true };
      points.push({ x: xs[target]!, y: ys[target]! });
      if (degree[target] !== 2 || junction[target]) break;
      const endpoint = first[target]!;
      const candidate = !used[endpoint >> 1] ? endpoint >> 1 : next[endpoint]! >> 1;
      if (used[candidate]) break;
      node = target; edge = candidate;
    }
    return { points, closed: false };
  };
  
  for (const priority of [0, 1]) {
    for (let node = 0; node < nodes.size; node++) {
      if ((degree[node]! > 2 || junction[node] ? 0 : degree[node] === 1 ? 1 : 2) !== priority) continue;
      for (let endpoint = first[node]!; endpoint >= 0; endpoint = next[endpoint]!) {
        const edge = endpoint >> 1;
        if (!used[edge]) result.push(trace(edge, node));
      }
    }
  }
  for (let edge = 0; edge < segments.length; edge += 1) {
    if (!used[edge]) result.push(trace(edge, endpoints[edge * 2]!));
  }
  return result.filter((line) => line.points.length >= 2);
}

function appendPolyline(
  path: PathWriter,
  points: readonly Point[],
  closed: boolean,
  transform: (point: Point) => Point
): void {
  if (points.length < 2) return;
  const start = transform(points[0]!);
  path.moveTo(start.x, start.y);
  for (let index = 1; index < points.length; index += 1) {
    const point = transform(points[index]!);
    path.lineTo(point.x, point.y);
  }
  if (closed) path.closePath();
}

export function collapseBoundaryPolyline<T extends Point>(points: readonly T[], closed: boolean): T[] {
  if (points.length < 3) return points.map((point) => ({ ...point }));
  const result: T[] = [];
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

export function smoothBoundaryPolylineStable(
  points: readonly Point[],
  iterations: number,
  closed: boolean
): Point[] {
  if (points.length < 3 || iterations <= 0) return points.map((point) => ({ ...point }));
  let current = points.map((point) => ({ ...point }));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    current = current.map((point, index) => {
      if (!closed && (index === 0 || index === current.length - 1)) return { ...point };
      const previous = current[(index - 1 + current.length) % current.length]!;
      const next = current[(index + 1) % current.length]!;
      const offsetX = (previous.x - point.x + next.x - point.x) * 0.25;
      const offsetY = (previous.y - point.y + next.y - point.y) * 0.25;
      const displacement = Math.hypot(offsetX, offsetY);
      const limit = Math.min(
        NATIVE_GRID_SIZE,
        Math.hypot(previous.x - point.x, previous.y - point.y),
        Math.hypot(next.x - point.x, next.y - point.y)
      ) * 0.25;
      
      const ratio = displacement > limit ? limit / displacement : 1;
      return {
        x: point.x + offsetX * ratio,
        y: point.y + offsetY * ratio
      };
    });
  }
  return current;
}

function pointKey(x: number, y: number): BoundaryPointKey {
  const px = Math.round(x * 1e6), py = Math.round(y * 1e6);
  const ix = px / 1e6, iy = py / 1e6;
  if (Number.isInteger(ix) && Number.isInteger(iy)
    && ix >= -33554432 && ix < 33554432 && iy >= -33554432 && iy < 33554432) {
    return (ix + 33554432) * 67108864 + iy + 33554432;
  }
  return `${px}:${py}`;
}

function mix(left: Point, right: Point, ratio: number): Point {
  return {
    x: left.x + (right.x - left.x) * ratio,
    y: left.y + (right.y - left.y) * ratio
  };
}
