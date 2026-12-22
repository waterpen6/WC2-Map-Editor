import { areaVisualTerrain, type MapContentVisualLayer, type MapDocument, type Point } from '@wc2/domain';
import { CoastlineProjectionIndex } from './coastline-projection';
import type { BoundaryPolyline } from './smoothed-boundaries';

const key = (point: Point) => `${point.x}:${point.y}`;
function repeatedEdges(loops: readonly Point[][]): number {
  const edges = new Set<string>();
  let repeated = 0;
  for (const loop of loops) for (let i = 0; i < loop.length; i++) {
    const edge = `${key(loop[i]!)}>${key(loop[(i + 1) % loop.length]!)}`;
    if (edges.has(edge)) repeated++; else edges.add(edge);
  }
  return repeated;
}

function contains(loops: readonly Point[][], point: Point): boolean {
  let inside = false;
  for (const loop of loops) for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!, b = loop[j]!;
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

 
export function repairRepeatedSourceCoastRuns(map: MapDocument, layer: MapContentVisualLayer,
  coastline: readonly BoundaryPolyline[], onUnresolved: (areaId: number, reason: string) => void): MapContentVisualLayer {
  let index: CoastlineProjectionIndex | undefined;
  const tolerance = Math.max(2, map.gridSize * 2.5);
  const width = map.width / map.gridSize, height = map.height / map.gridSize;
  let changed = false;
  const vectorAreaShapes = layer.vectorAreaShapes.map(shape => {
    const repeated = repeatedEdges(shape.loops), area = map.areas[shape.areaId];
    if (!repeated || !area) return shape;
    const bounds = area.bounds;
    const local = (point: Point) => point.x >= bounds.x - tolerance && point.x <= bounds.x + bounds.width + tolerance
      && point.y >= bounds.y - tolerance && point.y <= bounds.y + bounds.height + tolerance;
    if (shape.loops.some(loop => loop.some(point => !local(point)))) return shape;
    const samples: Array<Point & { own: boolean }> = [];
    for (let y = Math.max(1, Math.floor((bounds.y - tolerance) / map.gridSize)); y < Math.min(height - 1, Math.ceil((bounds.y + bounds.height + tolerance) / map.gridSize)); y++) {
      for (let x = Math.max(1, Math.floor((bounds.x - tolerance) / map.gridSize)); x < Math.min(width - 1, Math.ceil((bounds.x + bounds.width + tolerance) / map.gridSize)); x++) {
        const cell = y * width + x, owner = map.areaIds[cell]!;
        if (areaVisualTerrain(map.areas[owner]) !== areaVisualTerrain(area)
          || [cell - 1, cell + 1, cell - width, cell + width].some(next => map.areaIds[next] !== owner)) continue;
        samples.push({ x: (x + .5) * map.gridSize, y: (y + .5) * map.gridSize, own: owner === shape.areaId });
      }
    }
    const score = (loops: Point[][]) => {
      let own = 0, foreign = 0;
      for (const point of samples) if (contains(loops, point)) { if (point.own) own++; else foreign++; }
      return { own, foreign };
    };
    const before = score(shape.loops);
    if (before.own === samples.filter(point => point.own).length) return shape;
    index ??= new CoastlineProjectionIndex(coastline.map(line => ({ points: line.points, closed: line.closed })));
    const internal = new Set<string>();
    for (const boundary of layer.vectorBoundaries) {
      if (boundary.areaA !== shape.areaId && boundary.areaB !== shape.areaId) continue;
      const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
      for (let i = 0; i < count; i++) {
        const a = key(boundary.points[i]!), b = key(boundary.points[(i + 1) % boundary.points.length]!);
        internal.add(`${a}>${b}`); internal.add(`${b}>${a}`);
      }
    }
    let best: { loops: Point[][]; own: number; foreign: number; repeated: number } | undefined;
    let ambiguous = false;
    let hasCoastalRun = false;
    for (let loopIndex = 0; loopIndex < shape.loops.length; loopIndex++) {
      const loop = shape.loops[loopIndex]!;
      const hits = loop.map(point => index!.project(point, 1e-4));
      
      
      
      const coastal = loop.map((point, i) => !internal.has(`${key(point)}>${key(loop[(i + 1) % loop.length]!)}`));
      const start = coastal.findIndex(value => !value);
      if (start < 0) continue;
      const points = Array.from({ length: loop.length + 1 }, (_, i) => loop[(start + i) % loop.length]!);
      for (let cursor = 0; cursor < loop.length;) {
        const begin = cursor;
        if (!coastal[(start + cursor) % loop.length]) { cursor++; continue; }
        do { cursor++; } while (cursor < loop.length && coastal[(start + cursor) % loop.length]);
        const first = hits[(start + begin) % loop.length], last = hits[(start + cursor) % loop.length];
        if (!first || !last || first.pathId !== last.pathId || !coastline[first.pathId]!.closed) continue;
        hasCoastalRun = true;
        const pathId = first.pathId;
        const coast = coastline[pathId]!, count = coast.points.length;
        const arc = (from: number, to: number): Point[] => {
          const end = from + ((to - from) % count + count) % count;
          const result: Point[] = [];
          for (let i = Math.floor(from) + 1; i < end; i++) result.push(coast.points[i % count]!);
          return result;
        };
        const a = first.segmentIndex + first.ratio, b = last.segmentIndex + last.ratio;
        for (const middle of [arc(a, b), arc(b, a).reverse()]) {
          if (middle.some(point => !local(point))) continue;
          const replacement = [...points.slice(0, begin + 1), ...middle, ...points.slice(cursor)];
          replacement.pop();
          const loops = shape.loops.map((original, i) => i === loopIndex ? replacement : original);
          const duplicateCount = repeatedEdges(loops);
          if (duplicateCount >= repeated) continue;
          const next = score(loops);
          
          
          if (next.own <= before.own || next.foreign > before.foreign) continue;
          if (!best || next.own > best.own || next.own === best.own && next.foreign < best.foreign) {
            best = { loops, ...next, repeated: duplicateCount }; ambiguous = false;
          } else if (next.own === best.own && next.foreign === best.foreign
            && JSON.stringify(loops) !== JSON.stringify(best.loops)) ambiguous = true;
        }
      }
    }
    if (!best || ambiguous || best.repeated !== 0) {
      if (hasCoastalRun) onUnresolved(shape.areaId, !best ? 'no-compatible-arc' : ambiguous ? 'ambiguous-arc' : 'remaining-repeats');
      return shape;
    }
    changed = true;
    return { ...shape, loops: best.loops };
  });
  return changed ? { ...layer, vectorAreaShapes } : layer;
}
