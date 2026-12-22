import { cloneMapState } from "./defaults";
import { assertMapDimensions, MAX_MAP_CELLS, MIN_MAP_OBJECT_SCALE } from "./limits";
import { recomputeAreaGeometry } from "./topology";
import type { MapDocument, Point, Rect } from "./types";

export const MAX_RESIZE_CELLS = MAX_MAP_CELLS;

export function assertResizeDimensions(width: number, height: number): void {
  assertMapDimensions(width, height);
}

 
export function resizeMap(source: MapDocument, width: number, height: number): MapDocument {
  assertResizeDimensions(width, height);
  const sx = width / source.width, sy = height / source.height;
  const oldColumns = source.width / source.gridSize;
  const columns = width / source.gridSize, rows = height / source.gridSize;
  const raster = new Int16Array(columns * rows);
  const surviving = new Set<number>();
  for (let y = 0; y < rows; y += 1) {
    const sourceRow = Math.min(source.height / source.gridSize - 1, Math.floor((y + 0.5) / sy));
    for (let x = 0; x < columns; x += 1) {
      const sourceColumn = Math.min(oldColumns - 1, Math.floor((x + 0.5) / sx));
      const id = source.areaIds[sourceRow * oldColumns + sourceColumn]!;
      raster[y * columns + x] = id;
      if (id >= 0) surviving.add(id);
    }
  }
  const missing = Object.keys(source.areas).map(Number).filter(id => !surviving.has(id) && !source.unmappedAreaIds?.includes(id));
  if (missing.length) throw new Error(`这个尺寸会使 ${missing.length} 个小地块消失。请增大尺寸，或先合并这些地块后再缩小。`);
  
  const map = cloneMapState({ ...source, areaIds: new Int16Array(0), visualLayers: [] });
  if (map.roundtrip) {
    map.roundtrip.transform.scaleX *= sx;
    map.roundtrip.transform.scaleY *= sy;
    map.roundtrip.transform.offsetX *= sx;
    map.roundtrip.transform.offsetY *= sy;
  }
  const point = (p: Point): Point => ({ x: p.x * sx, y: p.y * sy });
  const rect = (r: Rect): Rect => ({ ...point(r), width: r.width * sx, height: r.height * sy });
  map.width = width;
  map.height = height;
  map.areaIds = raster;
  for (const area of Object.values(map.areas)) {
    if (map.unmappedAreaIds?.includes(area.id)) area.bounds = rect(area.bounds);
    area.anchors = {
      army: point(area.anchors.army), construction: point(area.anchors.construction), installation: point(area.anchors.installation)
    };
  }
  
  for (const object of [...map.labels, ...map.annotations]) {
    object.position = point(object.position);
    const angle = object.rotation * Math.PI / 180;
    const c = Math.cos(angle), s = Math.sin(angle);
    const kx = Math.tan(object.skewX * Math.PI / 180), ky = Math.tan(object.skewY * Math.PI / 180);
    const a = sx * (c - s * ky) * object.scaleX, b = sy * (s + c * ky) * object.scaleX;
    const d = sy * (s * kx + c) * object.scaleY, e = sx * (c * kx - s) * object.scaleY;
    const rotation = Math.atan2(sy * s, sx * c);
    const rc = Math.cos(rotation), rs = Math.sin(rotation);
    const scaleX = rc * a + rs * b, scaleY = -rs * e + rc * d;
    const skewX = Math.atan((rc * e + rs * d) / scaleY) * 180 / Math.PI;
    const skewY = Math.atan((-rs * a + rc * b) / scaleX) * 180 / Math.PI;
    if (![scaleX, scaleY, skewX, skewY].every(Number.isFinite)
      || scaleX < MIN_MAP_OBJECT_SCALE || scaleY < MIN_MAP_OBJECT_SCALE || Math.abs(skewX) > 60.000001 || Math.abs(skewY) > 60.000001) {
      throw new Error("这个缩放比例会使文字或图标变形超出支持范围，请保持宽高比例或减小调整幅度。");
    }
    object.rotation = rotation * 180 / Math.PI;
    object.scaleX = scaleX;
    object.scaleY = scaleY;
    object.skewX = Math.max(-60, Math.min(60, skewX));
    object.skewY = Math.max(-60, Math.min(60, skewY));
  }
  resizeMapVisualResources(source, map);
  recomputeAreaGeometry(map);
  
  map.adjacency = structuredClone(source.adjacency);
  map.blockedEdges = [...source.blockedEdges];
  map.oneWayEdges = structuredClone(source.oneWayEdges ?? []);
  return map;
}

export function resizeMapVisualResources(source: MapDocument, map: MapDocument, transformGeometry = true): void {
  const sx = map.width / source.width, sy = map.height / source.height;
  const point = (p: Point): Point => ({ x: p.x * sx, y: p.y * sy });
  const rect = (r: Rect): Rect => ({ ...point(r), width: r.width * sx, height: r.height * sy });
  const unitScale = Math.sqrt(sx * sy);
  if (source.nativeVisuals?.canvasBounds) map.nativeVisuals = { ...source.nativeVisuals, canvasBounds: rect(source.nativeVisuals.canvasBounds) };
  if (source.textureLibrary) map.textureLibrary = source.textureLibrary.map(asset => asset.bounds ? { ...asset, bounds: rect(asset.bounds) } : asset);
  for (const key of ["background", "sourceMask", "sourceColorGrid", "areaTexture", "oceanTexture"] as const) {
    const asset = source[key];
    if (asset?.bounds) map[key] = { ...asset, bounds: rect(asset.bounds) };
  }
  map.visualLayers = source.visualLayers.map(layer => {
    if (layer.kind === "image") return { ...layer, ...(layer.bounds ? { bounds: rect(layer.bounds) } : {}),
      asset: layer.asset.bounds ? { ...layer.asset, bounds: rect(layer.asset.bounds) } : layer.asset };
    if (!transformGeometry) return map.visualLayers.find(current => current.id === layer.id) ?? layer;
    if (layer.kind === "map") return {
      ...layer,
      vectorBoundaries: layer.vectorBoundaries.map(boundary => ({ ...boundary, points: boundary.points.map(point), bounds: rect(boundary.bounds) })),
      vectorAreaShapes: layer.vectorAreaShapes.map(shape => ({ ...shape, loops: shape.loops.map(loop => loop.map(point)) }))
    };
    if (layer.kind === "linework") return { ...layer, strokes: layer.strokes.map(stroke => ({ ...stroke, points: stroke.points.map(point), bounds: rect(stroke.bounds) })) };
    return { ...layer, strokes: layer.strokes.map(stroke => {
      const size = stroke.size * unitScale;
      if (size < 1 || size > 1024) throw new Error("这个尺寸会使已有画笔笔触超出支持的粗细范围，请减小调整幅度。");
      return { ...stroke, points: stroke.points.map(point), bounds: rect(stroke.bounds), size };
    }) };
  });
}
