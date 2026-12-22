import { areaVisualTerrain, mapContentLayer, type MapDocument, type MapVectorAreaShape, type MapVectorBoundary } from '@wc2/domain';
import { createRasterAreaBoundaryLoopFactory, prepareAreaFillPaths, type AreaBoundaryLoop, type BoundaryPolyline } from '@wc2/render-primitives';
import { packCoastline, unpackCoastline, coastlineBuffers, type PackedCoastline } from './coastline-transfer';

export interface PackedAreaFills { ids: Uint16Array; offsets: Uint32Array; lines: PackedCoastline }



export class RasterAreaFillCache {
  private key = '';
  private raster = new Int16Array();
  private terrains = new Int8Array();
  private loops = new Map<number, AreaBoundaryLoop[]>();
  private shapes = new Map<number, MapVectorAreaShape[]>();
  private boundaries = new Map<string, MapVectorBoundary>();
  private revision = -1;
  private coast: readonly BoundaryPolyline[] = [];
  private coastalTiles = new Map<number, Set<number>>();

  prepare(map: MapDocument, coast: readonly BoundaryPolyline[], revision = -1,
    patch?: { baseRevision: number; x: number; y: number; width: number; height: number }): PackedAreaFills | undefined {
    const layer = mapContentLayer(map);
    const shapes = new Map<number, MapVectorAreaShape[]>();
    for (const shape of layer?.vectorAreaShapes ?? []) {
      const group = shapes.get(shape.areaId);
      if (group) group.push(shape); else shapes.set(shape.areaId, [shape]);
    }
    const ids = Object.keys(map.areas).map(Number).filter(id => !shapes.get(id)?.some(shape => shape.loops.some(loop => loop.length >= 3)));
    if (!ids.length) {
      this.key = ''; this.raster = new Int16Array(); this.terrains = new Int8Array();
      this.loops.clear(); this.shapes.clear(); this.boundaries.clear(); this.coastalTiles.clear(); this.coast = []; this.revision = -1;
      return undefined;
    }
    const key = `${map.uid}:${map.width}:${map.height}:${map.gridSize}:${map.wrapX}`;
    const previous = this.key === key && this.raster.length === map.areaIds.length;
    const dirty = new Set<number>();
    const terrains = new Int8Array(32768).fill(-1);
    for (const area of Object.values(map.areas)) terrains[area.id] = Number(areaVisualTerrain(area) === 'land');
    let terrainChanged = !previous;
    const width = map.width / map.gridSize;
    const changedTerrainIds = previous && terrains.some((terrain, id) => terrain >= 0 && this.terrains[id]! >= 0 && terrain !== this.terrains[id]);
    const local = previous && !changedTerrainIds && patch?.baseRevision === this.revision ? patch : undefined;
    if (previous) {
      const currentWords = map.areaIds.byteOffset % 4 === 0
        ? new Uint32Array(map.areaIds.buffer, map.areaIds.byteOffset, Math.floor(map.areaIds.length / 2)) : null;
      const previousWords = new Uint32Array(this.raster.buffer, 0, Math.floor(this.raster.length / 2));
      const top = local?.y ?? 0, bottom = local ? local.y + local.height : map.height / map.gridSize;
      const left = local?.x ?? 0, right = local ? local.x + local.width : width;
      for (let y = top; y < bottom; y++) for (let i = y * width + left; i < y * width + right; i++) {
        if (!changedTerrainIds && currentWords && i % 2 === 0 && i + 1 < y * width + right
          && currentWords[i / 2] === previousWords[i / 2]) { i++; continue; }
        const before = this.raster[i]!, after = map.areaIds[i]!;
        const differentTerrain = this.terrains[before] !== terrains[after];
        if (before === after && !differentTerrain) continue;
        terrainChanged ||= differentTerrain;
        dirty.add(before); dirty.add(after);
        for (const neighbor of [i - width, i + width, i % width ? i - 1 : map.wrapX ? i + width - 1 : -1,
          i % width + 1 < width ? i + 1 : map.wrapX ? i - width + 1 : -1]) {
          if (neighbor < 0 || neighbor >= map.areaIds.length) continue;
          dirty.add(this.raster[neighbor]!); dirty.add(map.areaIds[neighbor]!);
        }
      }
    } else this.loops.clear();
    const boundaries = new Map(layer?.vectorBoundaries.map(boundary => [boundary.id, boundary]));
    for (const id of new Set([...this.shapes.keys(), ...shapes.keys()])) {
      const before = this.shapes.get(id), after = shapes.get(id);
      if (!before || !after || before.length !== after.length || after.some((shape, i) => shape !== before[i])) dirty.add(id);
    }
    for (const source of [this.boundaries, boundaries]) for (const [id, boundary] of source) {
      if (this.boundaries.get(id) === boundaries.get(id)) continue;
      dirty.add(boundary.areaA); dirty.add(boundary.areaB);
    }
    
    
    const coastChanged = this.coast.length !== coast.length || coast.some((line, i) => {
      const before = this.coast[i];
      return !before || before.closed !== line.closed || before.points.length !== line.points.length
        || line.points.some((point, j) => point.x !== before.points[j]!.x || point.y !== before.points[j]!.y)
        || Boolean(before.source) !== Boolean(line.source)
        || Boolean(line.source && before.source && (line.source.points.length !== before.source.points.length
          || line.source.points.some((point, j) => point.x !== before.source!.points[j]!.x || point.y !== before.source!.points[j]!.y)
          || line.source.distances.length !== before.source.distances.length || line.source.distances.some((value, j) => value !== before.source!.distances[j])
          || line.source.positions.length !== before.source.positions.length || line.source.positions.some((value, j) => value !== before.source!.positions[j])));
    });
    
    
    const tileSize = 128, height = map.height / map.gridSize, columns = Math.ceil(width / tileSize);
    if (!previous) this.coastalTiles.clear();
    if (!previous || dirty.size || changedTerrainIds) {
      for (let top = 0; top < height; top += tileSize) for (let left = 0; left < width; left += tileSize) {
        const right = Math.min(width, left + tileSize), bottom = Math.min(height, top + tileSize);
        if (local && (top >= local.y + local.height || bottom <= local.y - 1 ||
          (left >= local.x + local.width || right <= local.x - 1)
          && !(map.wrapX && local.x === 0 && right === width))) continue;
        const coastal = new Set<number>();
        const mark = (a: number, b: number) => { if (terrains[a] !== terrains[b]) { coastal.add(a); coastal.add(b); } };
        for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
          const i = y * width + x, id = map.areaIds[i]!;
          mark(id, x + 1 < width ? map.areaIds[i + 1]! : map.wrapX ? map.areaIds[y * width]! : -1);
          mark(id, y + 1 < height ? map.areaIds[i + width]! : -1);
          if (y === 0 || !map.wrapX && x === 0) mark(id, -1);
        }
        this.coastalTiles.set(top / tileSize * columns + left / tileSize, coastal);
      }
    }
    if ((terrainChanged || coastChanged) && previous) {
      for (const coastal of this.coastalTiles.values()) for (const id of coastal) dirty.add(id);
    }
    const wanted = new Set(ids);
    for (const id of this.loops.keys()) if (!wanted.has(id) || dirty.has(id)) this.loops.delete(id);
    let create: ReturnType<typeof createRasterAreaBoundaryLoopFactory> | undefined;
    const lines: AreaBoundaryLoop[] = [], offsets = new Uint32Array(ids.length + 1);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      let loops = this.loops.get(id);
      if (!loops) {
        create ??= createRasterAreaBoundaryLoopFactory(map, 2, coast);
        loops = create(id) ?? [];
        this.loops.set(id, loops);
      }
      offsets[i] = lines.length;
      for (const loop of loops) lines.push(loop);
    }
    offsets[ids.length] = lines.length;
    this.key = key;
    if (this.raster.length !== map.areaIds.length) this.raster = map.areaIds.slice();
    else this.raster.set(map.areaIds);
    this.terrains = terrains; this.shapes = shapes; this.boundaries = boundaries;
    this.revision = revision;
    this.coast = coast;
    return ids.length ? { ids: Uint16Array.from(ids), offsets, lines: packCoastline(lines) } : undefined;
  }
}

 
export function packRasterAreaFills(map: MapDocument, coast: readonly BoundaryPolyline[]): PackedAreaFills | undefined {
  const authored = new Set(mapContentLayer(map)?.vectorAreaShapes.filter(shape => shape.loops.some(loop => loop.length >= 3)).map(shape => shape.areaId));
  const ids = Object.keys(map.areas).map(Number).filter(id => !authored.has(id));
  if (!ids.length) return undefined;
  const create = createRasterAreaBoundaryLoopFactory(map, 2, coast);
  const lines: AreaBoundaryLoop[] = [], offsets = new Uint32Array(ids.length + 1);
  for (let i = 0; i < ids.length; i++) {
    offsets[i] = lines.length;
    for (const loop of create(ids[i]!) ?? []) lines.push(loop);
  }
  offsets[ids.length] = lines.length;
  return { ids: Uint16Array.from(ids), offsets, lines: packCoastline(lines) };
}

export function areaFillBuffers(value: PackedAreaFills): ArrayBuffer[] {
  return [value.ids.buffer as ArrayBuffer, value.offsets.buffer as ArrayBuffer, ...coastlineBuffers(value.lines)];
}

export async function unpackAreaFills(packed: PackedAreaFills, isCurrent: () => boolean): Promise<Map<number, AreaBoundaryLoop[]> | null> {
  const lines = await unpackCoastline(packed.lines, isCurrent);
  if (!lines || !isCurrent()) return null;
  const result = new Map<number, AreaBoundaryLoop[]>();
  for (let i = 0; i < packed.ids.length; i++) {
    result.set(packed.ids[i]!, lines.slice(packed.offsets[i], packed.offsets[i + 1]).map(line => ({ points: line.points, closed: true })));
  }
  await prepareAreaFillPaths([...result].map(([areaId, loops]) => ({ areaId, loops: loops.map(loop => loop.points) })), { includeSmall: true, isCurrent });
  return isCurrent() ? result : null;
}
