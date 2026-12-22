import { coalesceMapVectorBoundaries, mapVectorBoundaries, type MapDocument, type MapVectorBoundary, type Rect } from '@wc2/domain';
import { createMissingSourceBoundaries, ExactInternalBoundaryCoverageCache, hasSourceContourTopology, type BoundarySegment } from '@wc2/render-primitives';
import { createCoalescedInternalSegments } from '../render/boundary-instance-geometry';

const TILE_CELLS = 128;



export class BoundaryInternalCache {
  private key = '';
  private revision = -1;
  private tiles = new Map<number, BoundarySegment[]>();
  private groups = new Map<number, { source: MapVectorBoundary[]; result: MapVectorBoundary[] }>();
  private coverage = new ExactInternalBoundaryCoverageCache();
  private raster: Int16Array | null = null;
  private terrains = new Int8Array(32768).fill(-1);

  prepare(map: MapDocument, revision: number, dirty?: Rect): {
    raster: BoundarySegment[]; vectors: MapVectorBoundary[]; missing?: MapVectorBoundary[];
  } {
    const key = `${map.uid}:${map.width}:${map.height}:${map.gridSize}:${map.wrapX}:${hasSourceContourTopology(map)}`;
    const incremental = key === this.key && this.raster !== null;
    const localUpdate = incremental && this.revision === revision - 1 && dirty;
    if (!incremental) this.tiles.clear();
    if (key !== this.key) this.groups.clear();
    const changedBounds: Rect[] = [];
    const invalidate = (source: readonly MapVectorBoundary[]) => {
      for (const boundary of source) {
        let padding = map.gridSize * 1.05;
        if (boundary.id.startsWith('raster-outline:source:')) {
          padding = map.gridSize * 2;
          for (let i = 1; i < boundary.points.length; i++) {
            const a = boundary.points[i - 1]!, b = boundary.points[i]!;
            padding = Math.max(padding, Math.hypot(b.x - a.x, b.y - a.y) * 3);
          }
          if (boundary.closed && boundary.points.length) {
            const a = boundary.points[0]!, b = boundary.points.at(-1)!;
            padding = Math.max(padding, Math.hypot(b.x - a.x, b.y - a.y) * 3);
          }
        }
        const b = boundary.bounds;
        changedBounds.push({ x: b.x - padding, y: b.y - padding, width: b.width + padding * 2, height: b.height + padding * 2 });
      }
    };
    const groups = new Map<number, MapVectorBoundary[]>();
    for (const boundary of mapVectorBoundaries(map)) {
      const pair = (Math.min(boundary.areaA, boundary.areaB) + 1) * 65536 + Math.max(boundary.areaA, boundary.areaB) + 1;
      const group = groups.get(pair);
      if (group) group.push(boundary); else groups.set(pair, [boundary]);
    }
    const vectors: MapVectorBoundary[] = [];
    for (const [pair, entry] of this.groups) if (!groups.has(pair)) { invalidate(entry.source); this.groups.delete(pair); }
    for (const [pair, source] of groups) {
      const previous = this.groups.get(pair);
      const current = previous && previous.source.length === source.length && source.every((entry, i) => previous.source[i] === entry)
        ? previous : { source, result: coalesceMapVectorBoundaries(source) };
      if (current !== previous) { if (previous) invalidate(previous.source); invalidate(source); }
      this.groups.set(pair, current);
      vectors.push(...current.result);
    }
    if (!hasSourceContourTopology(map)) {
      const width = map.width / map.gridSize, height = map.height / map.gridSize;
      const columns = Math.ceil(width / TILE_CELLS), rows = Math.ceil(height / TILE_CELLS);
      const coverage = this.coverage.prepare(map);
      const terrains = new Int8Array(32768).fill(-1);
      for (const area of Object.values(map.areas)) terrains[area.id] = area.terrain === 'land' ? 1 : 0;
      const changedTiles = new Uint8Array(columns * rows);
      if (localUpdate) {
        const pad = map.gridSize * 2;
        changedBounds.push({ x: localUpdate.x - pad, y: localUpdate.y - pad,
          width: localUpdate.width + pad * 2, height: localUpdate.height + pad * 2 });
        if (map.wrapX && (localUpdate.x <= pad || localUpdate.x + localUpdate.width >= map.width - pad)) {
          changedBounds.push({ x: localUpdate.x <= pad ? map.width - pad : 0,
            y: localUpdate.y - pad, width: pad, height: localUpdate.height + pad * 2 });
        }
      }
      for (const b of changedBounds) {
        const left = Math.max(0, Math.floor(b.x / map.gridSize / TILE_CELLS));
        const top = Math.max(0, Math.floor(b.y / map.gridSize / TILE_CELLS));
        const right = Math.min(columns - 1, Math.floor((b.x + b.width) / map.gridSize / TILE_CELLS));
        const bottom = Math.min(rows - 1, Math.floor((b.y + b.height) / map.gridSize / TILE_CELLS));
        for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) changedTiles[y * columns + x] = 1;
      }
      for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
        const x = column * TILE_CELLS * map.gridSize, y = row * TILE_CELLS * map.gridSize;
        const bounds = { x, y, width: Math.min(TILE_CELLS * map.gridSize, map.width - x),
          height: Math.min(TILE_CELLS * map.gridSize, map.height - y) };
        if (incremental && !changedTiles[row * columns + column]) {
          if (localUpdate) continue;
          let changed = false;
          const left = column * TILE_CELLS - 1, right = Math.min(width + 1, (column + 1) * TILE_CELLS + 1);
          for (let y = Math.max(0, row * TILE_CELLS - 1); y < Math.min(height, (row + 1) * TILE_CELLS + 1) && !changed; y++) {
            const end = y * width + Math.min(width, right);
            for (let index = y * width + Math.max(0, left); index < end; index++) {
              const a = this.raster![index]!, b = map.areaIds[index]!;
              if (a !== b || a >= 0 && this.terrains[a] !== terrains[b]) { changed = true; break; }
            }
            if (map.wrapX && (left < 0 || right > width)) {
              const index = y * width + (left < 0 ? width - 1 : 0);
              const a = this.raster![index]!, b = map.areaIds[index]!;
              if (a !== b || a >= 0 && this.terrains[a] !== terrains[b]) changed = true;
            }
          }
          if (!changed) continue;
        }
        this.tiles.set(row * columns + column, createCoalescedInternalSegments(map, bounds, coverage));
      }
      if (this.raster?.length === map.areaIds.length) this.raster.set(map.areaIds);
      else this.raster = map.areaIds.slice();
      this.terrains = terrains;
    }
    this.key = key; this.revision = revision;
    if (hasSourceContourTopology(map)) {
      
      const missing = createMissingSourceBoundaries(map);
      return { raster: missing.segments, vectors: [...vectors, ...coalesceMapVectorBoundaries(missing.boundaries)],
        missing: missing.boundaries };
    }
    return { raster: [...this.tiles.values()].flat(), vectors };
  }
}
