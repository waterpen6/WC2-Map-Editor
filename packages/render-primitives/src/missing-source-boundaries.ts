import { areaVisualTerrain, mapContentLayer, mapVectorBoundaries, PackedRTree, type MapDocument, type MapVectorBoundary,
  type Point, type Rect } from '@wc2/domain';
import { pointsBounds, projectPointToSegment } from './path-geometry';
import type { BoundarySegment } from './smoothed-boundaries';

const EPSILON = 1e-4;
export const MISSING_SOURCE_BOUNDARY_ID_PREFIX = 'display-missing-source:';

export interface MissingSourceBoundaries {
   
  boundaries: MapVectorBoundary[];
   
  segments: BoundarySegment[];
}

interface FaceSegment { a: Point; b: Point }


const loopIndexes = new WeakMap<readonly Point[], PackedRTree<FaceSegment>>();
function loopIndex(loop: readonly Point[]): PackedRTree<FaceSegment> {
  let index = loopIndexes.get(loop);
  if (!index) {
    index = new PackedRTree(loop.map((a, i) => {
      const b = loop[(i + 1) % loop.length]!, bounds = pointsBounds([a, b]);
      return { bounds: { x: bounds.x - EPSILON, y: bounds.y - EPSILON, width: bounds.width + EPSILON * 2,
        height: bounds.height + EPSILON * 2 }, value: { a, b } };
    }));
    loopIndexes.set(loop, index);
  }
  return index;
}

 
export function hasMissingSourceBoundaryContacts(map: MapDocument): boolean {
  const width = map.width / map.gridSize, height = map.height / map.gridSize;
  if (!Number.isInteger(width) || !Number.isInteger(height) || map.areaIds.length !== width * height) return false;
  const stride = 65537;
  const authored = new Set<number>();
  for (const boundary of mapVectorBoundaries(map)) {
    authored.add((Math.min(boundary.areaA, boundary.areaB) + 1) * stride + Math.max(boundary.areaA, boundary.areaB) + 1);
  }
  const land = new Int8Array(stride).fill(-1);
  for (const area of Object.values(map.areas)) if (area.id >= 0 && area.id < stride) land[area.id] = areaVisualTerrain(area) === 'land' ? 1 : 0;
  const missing = (a: number, b: number) => a !== b && a >= 0 && b >= 0 && land[a]! >= 0 && land[a] === land[b]
    && !authored.has((Math.min(a, b) + 1) * stride + Math.max(a, b) + 1);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x, id = map.areaIds[index]!;
    if (x + 1 < width && missing(id, map.areaIds[index + 1]!)) return true;
    if (y + 1 < height && missing(id, map.areaIds[index + width]!)) return true;
  }
  return false;
}



export function createMissingSourceBoundaries(map: MapDocument): MissingSourceBoundaries {
  const empty: MissingSourceBoundaries = { boundaries: [], segments: [] };
  const width = map.width / map.gridSize, height = map.height / map.gridSize;
  if (!Number.isInteger(width) || !Number.isInteger(height) || map.areaIds.length !== width * height) return empty;
  const stride = 65537;
  const pairKey = (a: number, b: number) => (Math.min(a, b) + 1) * stride + Math.max(a, b) + 1;
  const authored = new Set<number>();
  for (const boundary of mapVectorBoundaries(map)) authored.add(pairKey(boundary.areaA, boundary.areaB));
  const land = new Int8Array(stride).fill(-1);
  for (const area of Object.values(map.areas)) if (area.id >= 0 && area.id < stride) land[area.id] = areaVisualTerrain(area) === 'land' ? 1 : 0;
  const contacts = new Map<number, { a: number; b: number; kind: 'land' | 'sea'; segments: BoundarySegment[]; bounds: Rect }>();
  const visit = (a: number, b: number, x1: number, y1: number, x2: number, y2: number) => {
    if (a === b || a < 0 || b < 0 || land[a]! < 0 || land[a] !== land[b]) return;
    const key = pairKey(a, b);
    if (authored.has(key)) return;
    let contact = contacts.get(key);
    if (!contact) {
      contact = { a: Math.min(a, b), b: Math.max(a, b), kind: land[a] === 1 ? 'land' : 'sea', segments: [],
        bounds: { x: x1, y: y1, width: 0, height: 0 } };
      contacts.set(key, contact);
    }
    contact.segments.push({ x1, y1, x2, y2, kind: contact.kind });
    const box = contact.bounds, right = Math.max(box.x + box.width, x2), bottom = Math.max(box.y + box.height, y2);
    box.x = Math.min(box.x, x1); box.y = Math.min(box.y, y1); box.width = right - box.x; box.height = bottom - box.y;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x, id = map.areaIds[index]!;
      if (x + 1 < width) visit(id, map.areaIds[index + 1]!, (x + 1) * map.gridSize, y * map.gridSize,
        (x + 1) * map.gridSize, (y + 1) * map.gridSize);
      if (y + 1 < height) visit(id, map.areaIds[index + width]!, x * map.gridSize, (y + 1) * map.gridSize,
        (x + 1) * map.gridSize, (y + 1) * map.gridSize);
    }
  }
  if (!contacts.size) return empty;

  const loops = new Map<number, Point[][]>();
  for (const shape of mapContentLayer(map)?.vectorAreaShapes ?? []) {
    if (!shape.loops.length) continue;
    const group = loops.get(shape.areaId);
    if (group) group.push(...shape.loops); else loops.set(shape.areaId, [...shape.loops]);
  }
  const faceIndex = (id: number): PackedRTree<FaceSegment>[] => (loops.get(id) ?? []).map(loopIndex);

  const result: MissingSourceBoundaries = { boundaries: [], segments: [] };
  for (const contact of contacts.values()) {
    
    
    if (loops.has(contact.a) && loops.has(contact.b)) {
      const pad = map.gridSize * 3, box = contact.bounds;
      const near = { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 };
      for (const points of sharedFaceEdges(faceIndex(contact.a), faceIndex(contact.b), near)) {
        result.boundaries.push({ id: `${MISSING_SOURCE_BOUNDARY_ID_PREFIX}${contact.a}:${contact.b}:${result.boundaries.length}`,
          areaA: contact.a, areaB: contact.b, points, bounds: pointsBounds(points), closed: false });
      }
    } else result.segments.push(...contact.segments);
  }
  return result;
}

function sharedFaceEdges(source: readonly PackedRTree<FaceSegment>[], target: readonly PackedRTree<FaceSegment>[], near: Rect): Point[][] {
  const pieces: Point[][] = [];
  for (const { a, b } of source.flatMap(index => index.search(near))) {
    const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    if (length2 <= EPSILON * EPSILON) continue;
    const at = (t: number) => t === 0 ? a : t === 1 ? b : { x: a.x + dx * t, y: a.y + dy * t };
    const bounds = pointsBounds([a, b]);
    for (const other of target.flatMap(index => index.search(bounds))) {
      const from = ((other.a.x - a.x) * dx + (other.a.y - a.y) * dy) / length2;
      const to = ((other.b.x - a.x) * dx + (other.b.y - a.y) * dy) / length2;
      const left = Math.max(0, Math.min(from, to)), right = Math.min(1, Math.max(from, to));
      if ((right - left) * Math.sqrt(length2) <= EPSILON) continue;
      const start = at(left), end = at(right);
      if (projectPointToSegment(start, other.a, other.b).distance <= EPSILON
        && projectPointToSegment(end, other.a, other.b).distance <= EPSILON) pieces.push([start, end]);
    }
  }
  return pieces;
}
