import { areaVisualTerrain, mapVectorBoundaries, PackedRTree, type MapVectorBoundary, type MapDocument, type NativeVisualSource, type Point, type Rect } from "@wc2/domain";
import { createSmoothedBoundaryPolylines, createTerrainCoastlinePolylines, createPathFromPolylines, snapInternalBoundaryEndpointsToCoastline, visitInternalMapBoundaries, createExactInternalBoundaryCoverage, vectorBoundaryJunctions, mapVectorBoundaryKind, type ExactInternalBoundaryCoverage, type BoundarySegment, type BoundaryPolyline, type NativeAreaPointCorrection } from "@wc2/render-primitives";
import { colorDistance, type NativeArtworkStyle, type Rgb } from "./native-artwork-style";
import { isNativeArtworkSnapshot } from "./native-artwork-snapshot";
import { yieldToBrowser } from './task-control';

const terrainCache = new WeakMap<MapDocument, { ids: Int16Array; signature: string; coast: BoundaryPolyline[]; land: Path2D }>();
const sourceTerrainCache = new WeakMap<NativeVisualSource, { dimensions: string; terrain: Uint8Array; coast: BoundaryPolyline[]; land: Path2D }>();
const boundaryCache = new WeakMap<MapDocument, { vectors: PackedRTree<{ boundary: MapVectorBoundary; order: number }>; coverage: ExactInternalBoundaryCoverage; hasVectors: boolean }>();

function localBoundaries(map: MapDocument, rect: Rect) {
  let cached = isNativeArtworkSnapshot(map) ? boundaryCache.get(map) : undefined;
  if (!cached) {
    const vectors = mapVectorBoundaries(map);
    cached = { hasVectors: vectors.length > 0, vectors: new PackedRTree(vectors.map((boundary, order) => ({
      bounds: boundary.bounds, value: { boundary, order }
    }))), coverage: createExactInternalBoundaryCoverage(map) };
    if (isNativeArtworkSnapshot(map)) boundaryCache.set(map, cached);
  }
  
  const padding = Math.max(map.gridSize * 4, map.style.borderWidth, map.style.seaBorderWidth);
  const vectors = cached.vectors.search({ x: rect.x - padding, y: rect.y - padding,
    width: rect.width + padding * 2, height: rect.height + padding * 2 })
    .sort((a, b) => a.order - b.order).map(item => item.boundary);
  return { vectors, coverage: cached.coverage, hasVectors: cached.hasVectors };
}
export function nativeArtworkTerrainGeometry(map: MapDocument) {
  const ready = terrainCache.get(map);
  if (ready && isNativeArtworkSnapshot(map)) return ready;
  const signature = `${map.width}:${map.height}:${map.gridSize}:${map.wrapX}:` + Object.values(map.areas).map(a => `${a.id}:${areaVisualTerrain(a)}`).join(",");
  let cached = terrainCache.get(map);
  if (!cached || cached.signature !== signature || cached.ids.length !== map.areaIds.length || !cached.ids.every((id, i) => map.areaIds[i] === id)) {
    const dimensions = `${map.width}:${map.height}:${map.gridSize}:${map.wrapX}`;
    const source = map.nativeVisuals;
    const previous = source && sourceTerrainCache.get(source);
    const kinds = new Uint8Array(Math.max(-1, ...Object.keys(map.areas).map(Number)) + 1);
    for (const area of Object.values(map.areas)) kinds[area.id] = areaVisualTerrain(area) === 'land' ? 1 : 0;
    const unchanged = previous?.dimensions === dimensions && previous.terrain.length === map.areaIds.length
      && map.areaIds.every((id, i) => (id < 0 ? 0 : kinds[id]!) === previous.terrain[i]);
    const coast = unchanged ? previous.coast : createTerrainCoastlinePolylines(map);
    const land = unchanged ? previous.land : createPathFromPolylines(coast);
    cached = { ids: map.areaIds.slice(), signature, coast, land };
    if (source && !unchanged) sourceTerrainCache.set(source, { dimensions,
      terrain: Uint8Array.from(map.areaIds, id => id < 0 ? 0 : kinds[id]!), coast, land });
    terrainCache.set(map, cached);
  }
  return cached;
}




function nativeCoastCorrespondence(lines: BoundaryPolyline[], rect: Rect, range: number, grid: number) {
  const distances = lines.map(line => {
    const result = [0];
    for (let i = 0; i < line.points.length; i++) {
      const a = line.points[i]!, b = line.points[(i + 1) % line.points.length]!;
      result.push(result[i]! + Math.hypot(b.x - a.x, b.y - a.y));
    }
    return result;
  });
  const tree = new PackedRTree(lines.flatMap((line, lineId) => line.points
    .slice(0, line.closed ? undefined : -1).flatMap((a, index) => {
      const b = line.points[(index + 1) % line.points.length]!;
      const bounds = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
      if (bounds.x > rect.x + rect.width + range || bounds.x + bounds.width < rect.x - range
        || bounds.y > rect.y + rect.height + range || bounds.y + bounds.height < rect.y - range) return [];
      return [{ bounds, value: { a, b, lineId, index } }];
    })));
  return (point: Point, lineId: number, vertex: number, offset: number, dx: number, dy: number): boolean => {
    const radius = Math.abs(offset) + 1e-4;
    let nearest = Infinity, compatible = false;
    for (const segment of tree.search({ x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2 })) {
      const sx = segment.b.x - segment.a.x, sy = segment.b.y - segment.a.y, squared = sx * sx + sy * sy;
      if (!squared) continue;
      const ratio = Math.max(0, Math.min(1, ((point.x - segment.a.x) * sx + (point.y - segment.a.y) * sy) / squared));
      const distance = Math.hypot(point.x - segment.a.x - ratio * sx, point.y - segment.a.y - ratio * sy);
      if (distance > nearest + 1e-4 || distance > radius) continue;
      const positions = distances[segment.lineId]!;
      let along = Math.abs(positions[segment.index]! + ratio * Math.sqrt(squared) - distances[lineId]![vertex]!);
      if (segment.lineId === lineId && lines[lineId]!.closed) along = Math.min(along, positions.at(-1)! - along);
      const same = segment.lineId === lineId && along <= grid * 1.5 && sx * dx + sy * dy >= 0;
      if (distance < nearest - 1e-4) compatible = same;
      else compatible ||= same;
      nearest = Math.min(nearest, distance);
    }
    return compatible;
  };
}

function retainNativeCoastTopology(original: BoundaryPolyline[], proposed: BoundaryPolyline[], rect: Rect, range: number) {
  const result = original.map(line => ({ ...line, points: line.points.map(point => ({ ...point })) }));
  const bounds = (a: Point, b: Point) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
  const tree = new PackedRTree(original.flatMap((line, lineId) => line.points
    .slice(0, line.closed ? undefined : -1).flatMap((a, index) => {
      const b = line.points[(index + 1) % line.points.length]!, box = bounds(a, b);
      if (box.x > rect.x + rect.width + range || box.x + box.width < rect.x - range
        || box.y > rect.y + rect.height + range || box.y + box.height < rect.y - range) return [];
      return [{ bounds: { x: box.x - range, y: box.y - range, width: box.width + range * 2, height: box.height + range * 2 },
        value: { lineId, index, a, b } }];
    })));
  const cross = (a: Point, b: Point, c: Point) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  const intersects = (a: Point, b: Point, c: Point, d: Point) => cross(a,b,c)*cross(a,b,d) < -1e-8 && cross(c,d,a)*cross(c,d,b) < -1e-8;
  
  
  
  for (const [lineId, line] of proposed.entries()) for (const [vertex, point] of line.points.entries()) {
    const source = original[lineId]!, current = result[lineId]!, count = line.points.length;
    const before = source.points[vertex]!;
    if (point.x === before.x && point.y === before.y) continue;
    const adjacent = [vertex - 1, vertex].filter(index => line.closed || index >= 0 && index < count - 1).map(index => (index + count) % count);
    const safe = adjacent.every(index => {
      const next = (index + 1) % count;
      const a = index === vertex ? point : current.points[index]!, b = next === vertex ? point : current.points[next]!;
      return !tree.search(bounds(a,b)).some(edge => {
        if (edge.lineId === lineId && adjacent.includes(edge.index)) return false;
        const other = result[edge.lineId]!, c = other.points[edge.index]!, d = other.points[(edge.index + 1) % other.points.length]!;
        return intersects(a,b,c,d) && !intersects(source.points[index]!,source.points[next]!,edge.a,edge.b);
      });
    });
    if (safe) current.points[vertex] = point;
  }
  return result;
}

export function alignNativeArtworkCoastline(lines: BoundaryPolyline[], pixels: ImageData, protectedPixels: Uint8Array,
  rect: Rect, scale: number, grid: number, profile: NativeArtworkStyle, changedAt: (x: number, y: number) => boolean) {
  
  
  const sampled = lines.map(line => {
    const positions: number[] = [];
    const points = line.points.flatMap((point, index) => {
      const next = line.points[(index + 1) % line.points.length]!;
      const outside = !line.closed && index === line.points.length - 1
        || Math.max(point.x, next.x) < rect.x || Math.min(point.x, next.x) > rect.x + rect.width
        || Math.max(point.y, next.y) < rect.y || Math.min(point.y, next.y) > rect.y + rect.height;
      const steps = outside ? 1 : Math.max(1, Math.ceil(Math.hypot(next.x - point.x, next.y - point.y) / Math.max(1, grid / 2)));
      return Array.from({ length: steps }, (_, step) => {
        if (line.source) {
          const start = line.source.positions[index]!;
          const end = line.source.positions[index + 1]
            ?? (line.closed ? line.source.positions[0]! + line.source.distances.at(-1)! : start);
          positions.push(start + (end - start) * step / steps);
        }
        return { x: point.x + (next.x - point.x) * step / steps, y: point.y + (next.y - point.y) * step / steps };
      });
    });
    
    
    return { ...line, points, ...(line.source ? { source: { ...line.source, positions: Float64Array.from(positions) } } : {}) };
  });
  const sameBranch = nativeCoastCorrespondence(sampled, rect, grid * 4, grid);
  const proposed = sampled.map((line, lineId) => ({ ...line, points: line.points.map((point, index) => {
    if (point.x < rect.x + grid * 2 || point.x > rect.x + rect.width - grid * 2
      || point.y < rect.y + grid * 2 || point.y > rect.y + rect.height - grid * 2) return point;
    let nearestChange = Infinity;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const x = (Math.floor(point.x / grid) + dx + .5) * grid, y = (Math.floor(point.y / grid) + dy + .5) * grid;
      if (changedAt(x, y)) nearestChange = Math.min(nearestChange, Math.hypot(x - point.x, y - point.y));
    }
    const weight = Math.min(1, Math.max(0, (nearestChange - grid * .75) / (grid * 1.5)));
    if (!weight) return point;
    const previous = line.points[(index + line.points.length - 1) % line.points.length]!, next = line.points[(index + 1) % line.points.length]!;
    const dx = next.x - previous.x, dy = next.y - previous.y, length = Math.hypot(dx, dy);
    if (!length) return point;
    const nx = -dy / length, ny = dx / length;
    let best = Infinity, offset = 0;
    
    
    for (let d = -grid * 4; d <= grid * 4; d += .5) {
      const px = Math.floor((point.x + nx * d - rect.x) * scale), py = Math.floor((point.y + ny * d - rect.y) * scale);
      if (px < 0 || py < 0 || px >= pixels.width || py >= pixels.height || protectedPixels[py * pixels.width + px]) continue;
      const p = (py * pixels.width + px) * 4, color: Rgb = [pixels.data[p]!, pixels.data[p + 1]!, pixels.data[p + 2]!];
      const distance = colorDistance(color, profile.coast);
      const score = distance + Math.abs(d) * .5;
      if (distance < 24 && score < best && sameBranch({ x: point.x + nx * d, y: point.y + ny * d }, lineId, index, d, dx, dy)) {
        best = score; offset = d;
      }
    }
    return { x: point.x + nx * offset * weight, y: point.y + ny * offset * weight };
  }) }));
  const coast = retainNativeCoastTopology(sampled, proposed, rect, grid * 4);
  return { coast, original: sampled, land: createPathFromPolylines(coast) };
}

export function nativeArtworkBoundaryPaths(segments: BoundarySegment[], grid: number, attachment?: { map: MapDocument; coast: BoundaryPolyline[]; originalCoast?: BoundaryPolyline[]; rect: Rect; addedPairs?: ReadonlySet<string> }): {
  paths: Path2D[]; joins: Path2D[]; coast: BoundaryPolyline[]; corrections: NativeAreaPointCorrection[];
  internal: Array<{ original: BoundaryPolyline; adjusted: BoundaryPolyline }>;
} {
  const local = attachment ? localBoundaries(attachment.map, attachment.rect) : null;
  const pair = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`;
  const vectors = (local?.vectors ?? []).filter(boundary => !attachment?.addedPairs || attachment.addedPairs.has(pair(boundary.areaA, boundary.areaB)));
  if (attachment && local!.hasVectors) {
    const { map, rect } = attachment;
    if (attachment.addedPairs) {
      const columns = map.width / grid, rows = map.height / grid;
      const at = (x: number, y: number) => {
        let cx = Math.floor(x / grid); const cy = Math.floor(y / grid);
        if (map.wrapX) cx = (cx % columns + columns) % columns;
        return cx < 0 || cx >= columns || cy < 0 || cy >= rows ? -1 : map.areaIds[cy * columns + cx]!;
      };
      segments = segments.filter(segment => {
        const x = (segment.x1 + segment.x2) / 2, y = (segment.y1 + segment.y2) / 2;
        const vertical = segment.x1 === segment.x2;
        return !local!.coverage.coversSegment(at(x - (vertical ? .01 : 0), y - (vertical ? 0 : .01)),
          at(x + (vertical ? .01 : 0), y + (vertical ? 0 : .01)), segment.x1, segment.y1, segment.x2, segment.y2);
      });
    } else {
      segments = segments.filter(segment => segment.kind === "coast");
      visitInternalMapBoundaries(map, (x1, y1, x2, y2, kind) => segments.push({ x1, y1, x2, y2, kind }),
        rect.x / grid, rect.y / grid, (rect.x + rect.width) / grid, (rect.y + rect.height) / grid, local!.coverage);
    }
  }
  const lines = createSmoothedBoundaryPolylines(segments, { coastIterations: 2, internalIterations: 2, coastGridSize: grid, internalGridSize: grid,
    fixedJunctions: vectorBoundaryJunctions(vectors, attachment?.rect) });
  for (const boundary of vectors) {
    const kind = mapVectorBoundaryKind(attachment!.map, boundary);
    if (kind && kind !== "coast" && boundary.points.length > 1) lines[kind].push({ points: boundary.points, closed: boundary.closed });
  }
  const corrections: NativeAreaPointCorrection[] = [];
  const internal: Array<{ original: BoundaryPolyline; adjusted: BoundaryPolyline }> = [];
  if (attachment) for (const kind of ["land", "sea"] as const) {
    const before = lines[kind];
    const source = attachment.originalCoast
      ? snapInternalBoundaryEndpointsToCoastline(attachment.map, before, attachment.originalCoast) : before;
    lines[kind] = snapInternalBoundaryEndpointsToCoastline(attachment.map, before, attachment.coast, attachment.originalCoast);
    for (let i = 0; i < before.length; i++) {
      internal.push({ original: source[i]!, adjusted: lines[kind][i]! });
      const line = before[i]!; if (line.closed || line.points.length < 2) continue;
      for (const endpoint of [0, line.points.length - 1]) {
        const from = line.points[endpoint]!, to = lines[kind][i]!.points[endpoint]!;
        if (Math.hypot(from.x-to.x, from.y-to.y) > 1e-5) corrections.push({ from, to });
        corrections.push({ from: source[i]!.points[endpoint]!, to });
      }
    }
  }
  const paths = [new Path2D(), new Path2D(), new Path2D()];
  const joins = [new Path2D(), new Path2D(), new Path2D()];
  for (const [index, kind] of (["land", "sea", "coast"] as const).entries()) {
    for (const line of lines[kind]) {
      if (!line.points.length) continue;
      paths[index]!.moveTo(line.points[0]!.x, line.points[0]!.y);
      for (const point of line.points.slice(1)) paths[index]!.lineTo(point.x, point.y);
      if (line.closed) paths[index]!.closePath();
      else if (kind !== "coast" && line.points.length > 1) {
        for (const [end, neighbor] of [[line.points[0]!, line.points[1]!], [line.points.at(-1)!, line.points.at(-2)!]]) {
          const length = Math.hypot(neighbor!.x - end!.x, neighbor!.y - end!.y);
          const ratio = Math.min(1, grid * .5 / Math.max(length, .001));
          joins[index]!.moveTo(end!.x, end!.y);
          joins[index]!.lineTo(end!.x + (neighbor!.x - end!.x) * ratio, end!.y + (neighbor!.y - end!.y) * ratio);
        }
      }
    }
  }
  return { paths, joins, coast: lines.coast, corrections, internal };
}


export async function nativeArtworkCoastDistances(lines: BoundaryPolyline[], rect: Rect, width: number, height: number,
  scale: number, range: number, landAt: (x: number, y: number) => boolean, signal?: AbortSignal,
  active?: Float32Array): Promise<Float32Array | null> {
  if (!lines.length) return null;
  const field = new Float32Array(width * height); field.fill(Infinity);
  const limit = range * range;
  let sliceStart = performance.now();
  for (const line of lines) {
    const count = line.closed ? line.points.length : line.points.length - 1;
    for (let index = 0; index < count; index++) {
      const a = line.points[index]!, b = line.points[(index + 1) % line.points.length]!;
      const dx = b.x - a.x, dy = b.y - a.y, lengthSquared = dx * dx + dy * dy;
      if (lengthSquared < 1e-8) continue;
      const left = Math.max(0, Math.floor((Math.min(a.x, b.x) - range - rect.x) * scale));
      const right = Math.min(width, Math.ceil((Math.max(a.x, b.x) + range - rect.x) * scale));
      const top = Math.max(0, Math.floor((Math.min(a.y, b.y) - range - rect.y) * scale));
      const bottom = Math.min(height, Math.ceil((Math.max(a.y, b.y) + range - rect.y) * scale));
      for (let py = top; py < bottom; py++) {
        const y = rect.y + (py + .5) / scale;
        for (let px = left; px < right; px++) {
          const offset = py * width + px;
          if (active && !active[offset]) continue;
          const x = rect.x + (px + .5) / scale;
          const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lengthSquared));
          const vx = x - a.x - t * dx, vy = y - a.y - t * dy, squared = vx * vx + vy * vy;
          const previous = field[offset]!;
          if (squared > limit || squared >= previous * previous) continue;
          const land = landAt(x, y);
          field[offset] = Math.sqrt(squared) * (land ? 1 : -1);
        }
        if (performance.now() - sliceStart > 8) {
          await yieldToBrowser(); signal?.throwIfAborted(); sliceStart = performance.now();
        }
      }
      if (performance.now() - sliceStart > 8) {
        await yieldToBrowser(); signal?.throwIfAborted(); sliceStart = performance.now();
      }
    }
  }
  return field;
}
