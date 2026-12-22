import { areaVisualTerrain, nativeVisualBaseline, nativeVisualTransform, type MapDocument, type Rect } from '@wc2/domain';
import { clipPolygonsToRect, installNativeAreaFillGeometry, visitInternalMapBoundaries,
  type BoundarySegment, type NativeAreaFillGeometry } from '@wc2/render-primitives';
import { nativeArtworkStyle } from './native-artwork-style';
import { drawNativeArtworkSource } from './native-artwork-source';
import { nativeArtworkObjectMask } from './native-artwork-repair';
import { alignNativeArtworkCoastline, nativeArtworkBoundaryPaths, nativeArtworkTerrainGeometry } from './native-artwork-coast';
import { nativeCoastalFillGeometry } from './native-artwork-fill';
import { isNativeArtworkSnapshot } from './native-artwork-snapshot';

const completed = new WeakMap<MapDocument, Set<string>>();



export async function prepareNativeBoundaryFill(map: MapDocument, bounds: Rect,
  signal?: AbortSignal): Promise<NativeAreaFillGeometry> {
  const grid = map.gridSize, padding = Math.max(32, grid * 6);
  const rect = { x: bounds.x - padding, y: bounds.y - padding,
    width: bounds.width + padding * 2, height: bounds.height + padding * 2 };
  
  
  const canvas = new OffscreenCanvas(Math.ceil(rect.width), Math.ceil(rect.height));
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    await drawNativeArtworkSource(context, map, rect, 1, signal);
    const source = map.nativeVisuals!, profile = await nativeArtworkStyle(source);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const protectedPixels = await nativeArtworkObjectMask(map, rect, 1, canvas.width, canvas.height);
    const original = new Map(nativeVisualBaseline(source).areas.map(area => [area.id, area.terrain]));
    const transform = nativeVisualTransform(map), columns = map.width / grid;
    const coast = alignNativeArtworkCoastline(nativeArtworkTerrainGeometry(map).coast, pixels, protectedPixels,
      rect, 1, grid, profile, (x, y) => {
        if (map.wrapX) x = (x % map.width + map.width) % map.width;
        if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
        const area = map.areas[map.areaIds[Math.floor(y / grid) * columns + Math.floor(x / grid)]!];
        const sx = (x - transform.offsetX) / transform.scaleX, sy = (y - transform.offsetY) / transform.scaleY;
        const id = sx < 0 || sy < 0 || sx >= source.width || sy >= source.height ? -1
          : source.areaIds[Math.floor(sy / source.gridSize) * (source.width / source.gridSize) + Math.floor(sx / source.gridSize)]!;
        return !!area && areaVisualTerrain(area) !== original.get(id);
      });
    const segments: BoundarySegment[] = [];
    visitInternalMapBoundaries(map, (x1, y1, x2, y2, kind) => segments.push({ x1, y1, x2, y2, kind }),
      Math.floor(rect.x / grid), Math.floor(rect.y / grid), Math.ceil((rect.x + rect.width) / grid), Math.ceil((rect.y + rect.height) / grid));
    const lines = nativeArtworkBoundaryPaths(segments, grid, { map, rect, coast: coast.coast, originalCoast: coast.original });
    const geometry = nativeCoastalFillGeometry(map, rect, coast.original, coast.coast, lines.internal, lines.corrections);
    const contains = (x: number, y: number) => x >= bounds.x && y >= bounds.y && x < bounds.x + bounds.width && y < bounds.y + bounds.height;
    const edges = geometry.edges.filter(edge => contains((edge.start.x + edge.end.x) / 2, (edge.start.y + edge.end.y) / 2));
    const key = (p: { x: number; y: number }) => `${Math.round(p.x * 1e5)}:${Math.round(p.y * 1e5)}`;
    const endpoints = new Set(edges.flatMap(edge => [key(edge.start), key(edge.end)]));
    const result: NativeAreaFillGeometry = { ...geometry, edges,
      points: geometry.points.filter(point => contains(point.from.x, point.from.y) || endpoints.has(key(point.from))),
      terrain: { bounds, original: clipPolygonsToRect(geometry.terrain!.original, bounds),
        land: clipPolygonsToRect(geometry.terrain!.land, bounds) } };
    signal?.throwIfAborted();
    installNativeAreaFillGeometry(map, result);
    return result;
  } finally { canvas.width = canvas.height = 0; }
}

export async function prepareNativeBoundaryFillRegion(map: MapDocument, rect: Rect,
  signal?: AbortSignal, accept?: (geometry: NativeAreaFillGeometry) => void): Promise<void> {
  for (const shift of map.wrapX ? [-map.width, 0, map.width] : [0]) {
  for (let y = Math.max(0, Math.floor(rect.y / 500) * 500); y < Math.min(map.height, rect.y + rect.height); y += 500) {
    for (let x = Math.max(0, Math.floor((rect.x + shift) / 500) * 500); x < Math.min(map.width, rect.x + shift + rect.width); x += 500) {
      signal?.throwIfAborted();
      let tiles = isNativeArtworkSnapshot(map) ? completed.get(map) : undefined;
      if (isNativeArtworkSnapshot(map) && !tiles) { tiles = new Set(); completed.set(map, tiles); }
      const key = `${x}:${y}`;
      if (tiles?.has(key)) continue;
      const result = await prepareNativeBoundaryFill(map, { x, y, width: Math.min(500, map.width - x), height: Math.min(500, map.height - y) }, signal);
      accept?.(result);
      tiles?.add(key);
    }
  }
  }
}
