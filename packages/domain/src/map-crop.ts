import { cloneMapState } from "./defaults";
import { compactAreaIds } from "./commands";
import { remapMapVectorTopology } from "./vector-topology";
import { assertResizeDimensions } from "./map-resize";
import { imageLayerBounds } from "./image-layers";
import { clipPolygonsToRect } from "./clip-polygon";
import { nonContactAdjacency, recomputeAreaGeometry, restoreNonContactPassages } from "./topology";
import type { MapDocument, Point, Rect } from "./types";

export function cropMap(source: MapDocument, crop: Rect): MapDocument {
  assertResizeDimensions(crop.width, crop.height);
  if (![crop.x, crop.y].every(value => Number.isSafeInteger(value) && value % source.gridSize === 0)) {
    throw new Error("裁剪边界必须对齐地图网格。");
  }
  const map = cloneMapState({ ...source, areaIds: new Int16Array(0), visualLayers: [] }), grid = source.gridSize;
  const columns = crop.width / grid, rows = crop.height / grid;
  const oldColumns = source.width / grid, oldRows = source.height / grid;
  const ox = crop.x / grid, oy = crop.y / grid;
  const raster = new Int16Array(columns * rows).fill(-1);
  for (let y = Math.max(0, -oy); y < Math.min(rows, oldRows - oy); y++) {
    const left = Math.max(0, -ox), right = Math.min(columns, oldColumns - ox);
    if (left < right) raster.set(source.areaIds.subarray((y + oy) * oldColumns + left + ox,
      (y + oy) * oldColumns + right + ox), y * columns + left);
  }
  const point = (p: Point): Point => ({ x: p.x - crop.x, y: p.y - crop.y });
  const rect = (r: Rect): Rect => ({ ...r, ...point(r) });
  map.width = crop.width; map.height = crop.height; map.areaIds = raster;
  if (map.roundtrip) { map.roundtrip.transform.offsetX -= crop.x; map.roundtrip.transform.offsetY -= crop.y; }
  for (const area of Object.values(map.areas)) {
    if (map.roundtrip && !area.sourceAreaIds) area.sourceAreaIds = [area.id];
    area.bounds = rect(area.bounds);
    area.anchors = { army: point(area.anchors.army), construction: point(area.anchors.construction), installation: point(area.anchors.installation) };
  }
  for (const object of [...map.labels, ...map.annotations]) object.position = point(object.position);
  const remoteLinks = nonContactAdjacency(source);
  recomputeAreaGeometry(map);
  restoreNonContactPassages(map, remoteLinks, source);
  for (const area of Object.values(map.areas)) if (area.entryCosts) {
    area.entryCosts = Object.fromEntries(Object.entries(area.entryCosts).filter(([id]) => map.adjacency[area.id]?.includes(Number(id))));
  }
  cropMapVisualResources(source, map, crop);
  const remap = compactAreaIds(map);
  if (remap) map.visualLayers = remapMapVectorTopology(map.visualLayers, id => remap.get(id) ?? id);
  return map;
}

export function cropMapVisualResources(source: MapDocument, map: MapDocument, crop: Rect, transformGeometry = true): void {
  const point = (p: Point): Point => ({ x: p.x - crop.x, y: p.y - crop.y });
  const rect = (r: Rect): Rect => ({ ...r, ...point(r) });
  for (const key of ["background", "sourceMask", "sourceColorGrid", "areaTexture", "oceanTexture"] as const) {
    const asset = source[key];
    if (asset) map[key] = { ...asset, bounds: rect(asset.bounds ?? { x: 0, y: 0, width: source.width, height: source.height }) };
  }
  if (source.textureLibrary) map.textureLibrary = source.textureLibrary.map(asset => ({ ...asset,
    bounds: rect(asset.bounds ?? { x: 0, y: 0, width: source.width, height: source.height }) }));
  if (source.nativeVisuals) map.nativeVisuals = { ...source.nativeVisuals,
    canvasBounds: rect(source.nativeVisuals.canvasBounds ?? { x: 0, y: 0, width: source.width, height: source.height }) };
  map.visualLayers = source.visualLayers.map(layer => {
    if (layer.kind === "image") return { ...layer, bounds: rect(imageLayerBounds(layer, source)),
      asset: { ...layer.asset, bounds: rect(layer.asset.bounds ?? { x: 0, y: 0, width: source.width, height: source.height }) } };
    if (!transformGeometry) return map.visualLayers.find(current => current.id === layer.id) ?? layer;
    if (layer.kind === "map") return { ...layer,
      vectorAreaShapes: layer.vectorAreaShapes.filter(shape => map.areas[shape.areaId]).flatMap(shape => {
        const loops = clipPolygonsToRect(shape.loops, crop).map(loop => loop.map(point));
        return loops.length ? [{ ...shape, loops }] : [];
      }),
      vectorBoundaries: layer.vectorBoundaries.flatMap(boundary => {
        const a = map.areas[boundary.areaA] ? boundary.areaA : -1, b = map.areas[boundary.areaB] ? boundary.areaB : -1;
        if (a === b) return [];
        const points = boundary.closed ? [...boundary.points, boundary.points[0]!] : boundary.points;
        return clipLine(points, crop).map((segment, index) => ({ ...boundary, id: `${boundary.id}-crop-${index}`,
          areaA: a, areaB: b, points: segment.map(point), bounds: boundsOf(segment.map(point)), closed: false }));
      })
    };
    if (layer.kind === "linework") return { ...layer, strokes: layer.strokes.map(stroke => ({ ...stroke, points: stroke.points.map(point), bounds: rect(stroke.bounds) })) };
    return { ...layer, strokes: layer.strokes.map(stroke => ({ ...stroke, points: stroke.points.map(point), bounds: rect(stroke.bounds) })) };
  });
}

function boundsOf(points: Point[]): Rect {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) { x = Math.min(x, p.x); y = Math.min(y, p.y); right = Math.max(right, p.x); bottom = Math.max(bottom, p.y); }
  return { x, y, width: right - x, height: bottom - y };
}

function clipLine(points: Point[], rect: Rect): Point[][] {
  const result: Point[][] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, dx = b.x - a.x, dy = b.y - a.y;
    let lo = 0, hi = 1;
    for (const [p, q] of [[-dx, a.x - rect.x], [dx, rect.x + rect.width - a.x],
      [-dy, a.y - rect.y], [dy, rect.y + rect.height - a.y]] as const) {
      if (p === 0) { if (q < 0) { hi = -1; break; } }
      else if (p < 0) lo = Math.max(lo, q / p);
      else hi = Math.min(hi, q / p);
    }
    if (lo > hi) continue;
    const start = { x: a.x + lo * dx, y: a.y + lo * dy }, end = { x: a.x + hi * dx, y: a.y + hi * dy };
    const last = result.at(-1), tail = last?.at(-1);
    if (tail && tail.x === start.x && tail.y === start.y) last!.push(end);
    else result.push([start, end]);
  }
  return result;
}
