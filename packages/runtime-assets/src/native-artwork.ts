import { areaVisualTerrain, isDefaultAreaEffects, nativeVisualBaseline, nativeVisualObjectChanges, nativeVisualOverlays, resolveMapObjectBoundaryPlacement, type AreaEffects, type AreaEffectOverride, type MapArea, type MapDocument, type NativeVisualSource, type Rect } from "@wc2/domain";
import { colorDistance, nativeArtworkStyle, parseRgb, rgbCss, type NativeArtworkStyle, type Rgb } from "./native-artwork-style";
import { nativeArtworkEffects } from "./native-artwork-effects";
import { nativeArtworkTexture } from "./native-artwork-textures";
import { strokeCoastEffectBands } from "./render-tile";
import { clipPolygonsToRect, installNativeAreaFillGeometry, type NativeAreaFillGeometry, type BoundarySegment } from "@wc2/render-primitives";
import { alignNativeArtworkCoastline, nativeArtworkBoundaryPaths, nativeArtworkCoastDistances, nativeArtworkTerrainGeometry } from "./native-artwork-coast";
import { addNativeBoundaryRepairWeights, nativeArtworkLocalMaterial, nativeArtworkObjectMask } from "./native-artwork-repair";
import { repairNativeAreaEffectEdges } from "./native-artwork-area-edges";
import { annotationBounds, mapLabelBounds, sourceTextureScaleX, softLightTextureChannel } from "@wc2/render-primitives";
import { drawNativeBelowObjects } from "./native-artwork-objects";
import { nativeCoastalFillGeometry, nativeArtworkPixelOwners } from "./native-artwork-fill";
import { drawNativeArtworkSource } from './native-artwork-source';
import { nativeVisualTransform, textureImageLayers } from "@wc2/domain";
import { drawTextureImageLayers } from "./image-texture-layers";
import { createTerrainClipPaths } from "@wc2/render-primitives";
import { isNativeArtworkSnapshot } from "./native-artwork-snapshot";
import { renderNativeEffectTile } from './native-artwork-effect-tile';
import { yieldToBrowser } from './task-control';

export { nativeArtworkStyle, sampledArtworkMapStyle } from "./native-artwork-style";
export type { NativeArtworkStyle } from "./native-artwork-style";

function sameEffects(left: AreaEffects, right: AreaEffects): boolean {
  return (Object.keys(left) as Array<keyof AreaEffects>).every(key => left[key] === right[key]);
}

function sameVisibleEffects(left: AreaEffects, right: AreaEffects, grid: number, scale: number): boolean {
  if (sameEffects(left, right)) return true;
  if (!Number.isFinite(scale) || !isDefaultAreaEffects(right)) return false;
  if (!isDefaultAreaEffects({ ...left, wave: 0, ripple: 0, distort: 0 })) return false;
  
  
  return (Math.abs(left.wave) * 5 + Math.abs(left.ripple) * 4 + Math.abs(left.distort) * 3.5) * grid * scale < .5 - 1e-6;
}

const snapshotObjects = new WeakMap<MapDocument, {
  appearance: string;
  changes: ReturnType<typeof nativeVisualObjectChanges>;
  overlay: MapDocument;
}>();
const baselineAreas = new WeakMap<ReturnType<typeof nativeVisualBaseline>, Map<number, MapArea>>();

function artworkObjects(map: MapDocument) {
  const appearance = map.nativeVisuals!.appearance;
  const cached = snapshotObjects.get(map);
  if (cached?.appearance === appearance && isNativeArtworkSnapshot(map)) return cached;
  const changes = nativeVisualObjectChanges(map);
  const value = { appearance, changes, overlay: nativeVisualOverlays(map, changes) };
  if (isNativeArtworkSnapshot(map)) snapshotObjects.set(map, value);
  return value;
}

function originalAreas(baseline: ReturnType<typeof nativeVisualBaseline>): Map<number, MapArea> {
  let areas = baselineAreas.get(baseline);
  if (!areas) { areas = new Map(baseline.areas.map(area => [area.id, area])); baselineAreas.set(baseline, areas); }
  return areas;
}

export function nativeArtworkHasEdits(map: MapDocument): boolean {
  const source = map.nativeVisuals;
  if (!source) return false;
  if (source.canvasBounds) return true;
  const { changes: objects, overlay } = artworkObjects(map);
  if (objects.labels.size || objects.annotations.size || overlay.labels.length || overlay.annotations.length) return true;
  if (source.width !== map.width || source.height !== map.height || source.gridSize !== map.gridSize || source.wrapX !== map.wrapX) return true;
  if (map.visualLayers.some(layer => layer.visible && layer.opacity > 0 && layer.kind !== "map"
    && (layer.kind === "image" ? layer.texture !== false && map.layers.background : layer.strokes.length > 0))) return true;
  const baseline = nativeVisualBaseline(source);
  if (["terrain", "borders", "background"].some(key => map.layers[key as keyof typeof map.layers] !== baseline.layers[key])) return true;
  if (Object.keys(map.areas).length !== baseline.areas.length) return true;
  if ((map.areaTexture?.dataUrl ?? null) !== (baseline.areaTexture ?? null)
    || (map.oceanTexture?.dataUrl ?? null) !== (baseline.oceanTexture ?? null)
    || (map.areaTexture?.textureSampling ?? "features") !== (baseline.landTextureSampling ?? "features")
    || (map.oceanTexture?.textureSampling ?? "features") !== (baseline.oceanTextureSampling ?? "features")) return true;
  const original = originalAreas(baseline);
  for (const area of Object.values(map.areas)) {
    const before = original.get(area.id);
    if (!before || areaVisualTerrain(area) !== before.terrain || area.color !== before.color
      || area.usesGlobalColor !== before.usesGlobalColor || !sameEffects(area.effects, before.effects)) return true;
  }
  for (const key of ['landTextureFollowsColor', 'oceanTextureFollowsColor'] as const) {
    if (Boolean(baseline.style[key]) !== Boolean(map.style[key])) return true;
  }
  for (const key of ["landColor", "oceanColor", "borderColor", "borderWidth", "seaBorderColor", "seaBorderWidth", "coastColor", "coastWidth",
    "borderLineStyle", "seaBorderLineStyle", "coastLineStyle", "internalDashLength", "internalDashGap", "seaInternalDashLength", "seaInternalDashGap",
    "landTextureOpacity", "landTextureScale", "landTextureTint", "landTextureTintStrength",
    "oceanTextureOpacity", "oceanTextureScale", "oceanTextureTint", "oceanTextureTintStrength",
    "coastEffectMode", "coastGlowEnabled", "coastGlowPlacement", "coastGlowColor", "coastGlowWidth", "coastGlowOffset", "coastGlowOpacity",
    "coastShadowEnabled", "coastShadowColor", "coastShadowWidth", "coastShadowOffset", "coastShadowOpacity"] as const) {
    if (baseline.style[key] !== map.style[key]) return true;
  }
  if (source.areaIds.length !== map.areaIds.length) return true;
  for (let i = 0; i < map.areaIds.length; i++) if (source.areaIds[i] !== map.areaIds[i]) return true;
  return false;
}

export function nativeArtworkTileFile(source: NativeVisualSource, index: number) {
  const name = `map${source.mapId}_${index}`;
  const file = source.files.find(file => file.name === `${name}@2x.webp`)
    ?? source.files.find(file => file.name === `${name}@2x.png`)
    ?? source.files.find(file => file.name === `${name}.webp`)
    ?? source.files.find(file => file.name === `${name}.png`);
  if (!file) throw new Error(`Missing native artwork tile ${index}`);
  return file;
}

export function nativeArtworkTileNeedsEdits(map: MapDocument, rect: Rect, override?: AreaEffectOverride | null, scale = Infinity, includeEffects = true): boolean {
  if (textureImageLayers(map).length) return true;
  const source = map.nativeVisuals!, baseline = nativeVisualBaseline(source);
  const { changes: objects, overlay } = artworkObjects(map);
  const below = (item: MapDocument['labels'][number] | MapDocument['annotations'][number], bounds: Rect) => item.visible && item.opacity > 0
    && resolveMapObjectBoundaryPlacement(item.boundaryPlacement, map.style.objectBoundaryPlacement) === 'below'
    && bounds.x < rect.x + rect.width && bounds.x + bounds.width > rect.x
    && bounds.y < rect.y + rect.height && bounds.y + bounds.height > rect.y;
  if (map.layers.labels && overlay.labels.some(item => below(item, mapLabelBounds(item)))
    || map.layers.annotations && overlay.annotations.some(item => below(item, annotationBounds(item)))) return true;
  const { scaleX: sx, scaleY: sy, offsetX: ox, offsetY: oy } = nativeVisualTransform(map);
  const intersects = (r: Rect): boolean => r.x * sx + ox < rect.x + rect.width && (r.x + r.width) * sx + ox > rect.x
    && r.y * sy + oy < rect.y + rect.height && (r.y + r.height) * sy + oy > rect.y;
  if (source.bakedLabels.some(label => objects.labels.has(label.id) && intersects(mapLabelBounds(label)))
    || source.bakedAnnotations.some(icon => objects.annotations.has(icon.id) && intersects(annotationBounds(icon)))) return true;
  if (source.canvasBounds || map.width !== source.width || map.height !== source.height || map.gridSize !== source.gridSize) return true;
  if (Object.keys(baseline.style).some(key => baseline.style[key as keyof typeof map.style] !== map.style[key as keyof typeof map.style])
    || ["terrain", "borders", "background"].some(key => baseline.layers[key] !== map.layers[key as keyof typeof map.layers])
    || (map.areaTexture?.dataUrl ?? null) !== (baseline.areaTexture ?? null) || (map.oceanTexture?.dataUrl ?? null) !== (baseline.oceanTexture ?? null)
    || (map.areaTexture?.textureSampling ?? "features") !== (baseline.landTextureSampling ?? "features")
    || (map.oceanTexture?.textureSampling ?? "features") !== (baseline.oceanTextureSampling ?? "features")) return true;
  const original = originalAreas(baseline);
  const compared = new Set<number>(), grid = map.gridSize, columns = map.width / grid;
  for (let y = Math.max(0, Math.floor(rect.y / grid)); y < Math.min(map.height / grid, Math.ceil((rect.y + rect.height) / grid)); y++) {
    for (let x = Math.floor(rect.x / grid); x < Math.ceil((rect.x + rect.width) / grid); x++) {
      if (!map.wrapX && (x < 0 || x >= columns)) continue;
      const index = y * columns + (x % columns + columns) % columns, id = map.areaIds[index]!;
      const previousId = source.areaIds[index]!;
      if ((id < 0) !== (previousId < 0)) return true;
      const neighbors = [index + columns];
      if (index % columns + 1 < columns) neighbors.push(index + 1);
      else if (map.wrapX) neighbors.push(index - columns + 1);
      for (const neighbor of neighbors) if (neighbor < map.areaIds.length
        && (id === map.areaIds[neighbor]) !== (previousId === source.areaIds[neighbor])) return true;
      const pair = (id + 1) * 32769 + previousId + 1;
      if (compared.has(pair)) continue; compared.add(pair);
      const before = original.get(previousId), area = map.areas[id];
      if (!before || !area) continue;
      const effects = override?.targetAreaIds.has(id) ? { ...area.effects, [override.key]: override.value } : area.effects;
      if (areaVisualTerrain(area) !== before.terrain || area.color !== before.color || area.usesGlobalColor !== before.usesGlobalColor
        || includeEffects && !sameVisibleEffects(effects, before.effects, map.gridSize, scale)) return true;
    }
  }
  return false;
}


export async function renderNativeArtworkTile(map: MapDocument, index: number, edge: number, override?: AreaEffectOverride | null, signal?: AbortSignal, onGeometry?: (geometry: NativeAreaFillGeometry) => void, workingBytes = 64 * 1024 * 1024): Promise<ImageBitmap> {
  const source = map.nativeVisuals!;
  const tileColumns = Math.ceil(map.width / 500), tx = (index - 1) % tileColumns * 500, ty = Math.floor((index - 1) / tileColumns) * 500;
  const effectBounds = { x: tx - 128, y: ty - 128, width: Math.min(500, map.width - tx) + 256, height: Math.min(500, map.height - ty) + 256 };
  if (!nativeArtworkTileNeedsEdits(map, effectBounds, override, Infinity, false)) {
    const filtered = await renderNativeEffectTile(map, index, edge, sameVisibleEffects, override, signal, workingBytes);
    if (filtered) return filtered;
  }
  const profile = await nativeArtworkStyle(source);
  signal?.throwIfAborted();
  const columns = Math.ceil(map.width / 500);
  const x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
  const width = Math.min(500, map.width - x), height = Math.min(500, map.height - y);
  const scale = edge / 500, padding = Math.max(128, map.gridSize * 4, profile.coastWidth * 2, map.style.coastWidth * 2,
    map.style.coastGlowWidth + Math.abs(map.style.coastGlowOffset), map.style.coastShadowWidth + Math.abs(map.style.coastShadowOffset));
  const inset = Math.ceil(padding * scale) / scale;
  
  const outputWidth = Math.max(1, Math.round(width * scale)), outputHeight = Math.max(1, Math.round(height * scale));
  const step = Math.max(32, Math.floor(Math.sqrt(Math.max(0, workingBytes - outputWidth * outputHeight * 4) / 64) - inset * scale * 2));
  const result: NativeAreaFillGeometry = { points: [], edges: [], areaIds: [], bounds: [] };
  const collect = (value: NativeAreaFillGeometry) => {
    result.points.push(...value.points); result.edges.push(...value.edges); result.areaIds.push(...value.areaIds);
    result.bounds!.push(...value.bounds ?? []);
    if (value.terrain) {
      result.terrain ??= { bounds: { x, y, width, height }, original: [], land: [] };
      result.terrain.original.push(...value.terrain.original); result.terrain.land.push(...value.terrain.land);
    }
  };
  const complete = (bitmap: ImageBitmap): ImageBitmap => {
    result.areaIds = [...new Set(result.areaIds)];
    installNativeAreaFillGeometry(map, result); onGeometry?.(result);
    return bitmap;
  };
  if (step >= Math.max(outputWidth, outputHeight)) {
    return complete(await renderNativeArtworkRegion(map, profile, { x, y, width, height }, scale, inset, override, signal, collect));
  }
  const output = new OffscreenCanvas(outputWidth, outputHeight), target = output.getContext('2d')!;
  try {
    for (let py = 0; py < outputHeight; py += step) for (let px = 0; px < outputWidth; px += step) {
      signal?.throwIfAborted();
      const w = Math.min(step, outputWidth - px), h = Math.min(step, outputHeight - py);
      const bitmap = await renderNativeArtworkRegion(map, profile,
        { x: x + px / scale, y: y + py / scale, width: w / scale, height: h / scale }, scale, inset, override, signal, collect);
      try { target.drawImage(bitmap, px, py); } finally { bitmap.close(); }
    }
    return complete(output.transferToImageBitmap());
  } finally { output.width = output.height = 0; }
}

async function renderNativeArtworkRegion(map: MapDocument, profile: NativeArtworkStyle, bounds: Rect,
  scale: number, inset: number, override: AreaEffectOverride | null | undefined, signal: AbortSignal | undefined,
  onGeometry: (geometry: NativeAreaFillGeometry) => void): Promise<ImageBitmap> {
  const { x, y, width, height } = bounds;
  const rect = { x: x - inset, y: y - inset, width: width + inset * 2, height: height + inset * 2 };
  const canvas = new OffscreenCanvas(1, 1);
  canvas.width = Math.max(1, Math.ceil(rect.width * scale)); canvas.height = Math.max(1, Math.ceil(rect.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Cannot allocate native artwork tile");
  try {
    await drawNativeArtworkSource(context, map, rect, scale, signal);
    if (nativeArtworkTileNeedsEdits(map, rect, override)) await paintNativeArtworkEdits(context, map, profile, rect, scale, override, signal, geometry => {
      const contains = (px: number, py: number) => px >= x && px < x + width && py >= y && py < y + height;
      const edges = geometry.edges.filter(({ start, end }) => contains((start.x + end.x) / 2, (start.y + end.y) / 2));
      const pointKey = (p: { x: number; y: number }) => `${Math.round(p.x * 1e5)}:${Math.round(p.y * 1e5)}`;
      const endpoints = new Set(edges.flatMap(edge => [pointKey(edge.start), pointKey(edge.end)]));
      const owned: NativeAreaFillGeometry = {
        points: geometry.points.filter(({ from }) => contains(from.x, from.y) || endpoints.has(pointKey(from))),
        edges, areaIds: geometry.areaIds.filter(id => {
          const area = map.areas[id];
          return area && area.bounds.x < x + width && area.bounds.x + area.bounds.width > x
            && area.bounds.y < y + height && area.bounds.y + area.bounds.height > y;
        }), bounds: geometry.bounds ?? [] };
      if (geometry.terrain) {
        const bounds = { x, y, width, height };
        owned.terrain = { bounds, original: clipPolygonsToRect(geometry.terrain.original, bounds),
          land: clipPolygonsToRect(geometry.terrain.land, bounds) };
      }
      onGeometry(owned);
    });
    await drawNativeBelowObjects(context, map, rect, scale, profile);
    return await createImageBitmap(canvas, Math.round(inset * scale), Math.round(inset * scale),
      Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  } finally { canvas.width = canvas.height = 0; }
}

async function paintNativeArtworkEdits(context: OffscreenCanvasRenderingContext2D, map: MapDocument, profile: NativeArtworkStyle, rect: Rect, scale: number, override?: AreaEffectOverride | null, signal?: AbortSignal, onGeometry?: (geometry: NativeAreaFillGeometry) => void): Promise<void> {
  const textureLayers = textureImageLayers(map);
  const hasTextureImages = textureLayers.length > 0;
  const textureLand = textureLayers.some(layer => layer.textureTerrain !== "sea");
  const textureSea = textureLayers.some(layer => layer.textureTerrain !== "land");
  const source = map.nativeVisuals!, baseline = nativeVisualBaseline(source);
  const textureChanges = {
    land: (map.areaTexture?.dataUrl ?? null) !== (baseline.areaTexture ?? null)
      || Boolean(map.style.landTextureFollowsColor) !== Boolean(baseline.style.landTextureFollowsColor)
      || (map.areaTexture?.textureSampling ?? "features") !== (baseline.landTextureSampling ?? "features")
      || ["landTextureOpacity", "landTextureScale", "landTextureTint", "landTextureTintStrength"].some(key => map.style[key as keyof typeof map.style] !== baseline.style[key as keyof typeof map.style]),
    sea: (map.oceanTexture?.dataUrl ?? null) !== (baseline.oceanTexture ?? null)
      || Boolean(map.style.oceanTextureFollowsColor) !== Boolean(baseline.style.oceanTextureFollowsColor)
      || (map.oceanTexture?.textureSampling ?? "features") !== (baseline.oceanTextureSampling ?? "features")
      || ["oceanTextureOpacity", "oceanTextureScale", "oceanTextureTint", "oceanTextureTintStrength"].some(key => map.style[key as keyof typeof map.style] !== baseline.style[key as keyof typeof map.style])
  };
  const textures = { land: map.areaTexture ? await nativeArtworkTexture(map.areaTexture) : profile.land.texture,
    sea: map.oceanTexture ? await nativeArtworkTexture(map.oceanTexture) : profile.sea.texture };
  const colors = { land: map.style.landTextureFollowsColor || map.style.landColor !== baseline.style.landColor ? parseRgb(map.style.landColor) : profile.land.color,
    sea: map.style.oceanTextureFollowsColor || map.style.oceanColor !== baseline.style.oceanColor ? parseRgb(map.style.oceanColor) : profile.sea.color };
  const tints = { land: parseRgb(map.style.landTextureTint), sea: parseRgb(map.style.oceanTextureTint) };
  const original = originalAreas(baseline);
  const grid = map.gridSize, columns = map.width / grid, rows = map.height / grid;
  const x0 = Math.max(0, Math.floor(rect.x / grid)), x1 = Math.min(columns, Math.ceil((rect.x + rect.width) / grid));
  const y0 = Math.max(0, Math.floor(rect.y / grid)), y1 = Math.min(rows, Math.ceil((rect.y + rect.height) / grid));
  const { scaleX, scaleY, offsetX, offsetY } = nativeVisualTransform(map);
  const sourceId = (index: number): number => {
    if (index < 0) return -1;
    const x = ((index % columns + .5) * grid - offsetX) / scaleX;
    const y = ((Math.floor(index / columns) + .5) * grid - offsetY) / scaleY;
    if (x < 0 || y < 0 || x >= source.width || y >= source.height) return -1;
    return source.areaIds[Math.floor(y / source.gridSize) * (source.width / source.gridSize) + Math.floor(x / source.gridSize)] ?? -1;
  };
  const indexAt = (x: number, y: number): number => {
    if (map.wrapX) x = (x % map.width + map.width) % map.width;
    return x < 0 || y < 0 || x >= map.width || y >= map.height ? -1 : Math.floor(y / grid) * columns + Math.floor(x / grid);
  };
  let pixels = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
  const data = pixels.data;
  const objectChanges = artworkObjects(map).changes;
  const protectedPixels = await nativeArtworkObjectMask(map, rect, scale, pixels.width, pixels.height, {
    labels: new Set(source.bakedLabels.filter(label => !objectChanges.labels.has(label.id)).map(label => label.id)),
    annotations: new Set(source.bakedAnnotations.filter(icon => !objectChanges.annotations.has(icon.id)).map(icon => icon.id))
  });
  const removedPixels = objectChanges.labels.size || objectChanges.annotations.size
    ? await nativeArtworkObjectMask(map, rect, scale, pixels.width, pixels.height, objectChanges) : new Uint8Array(protectedPixels.length);
  const allObjects = protectedPixels.map((value, i) => value || removedPixels[i] ? 1 : 0);
  const retained = data.slice();
  let localMaterial: ReturnType<typeof nativeArtworkLocalMaterial>;
  const coastPalette = profile.coastRamp ? [...profile.coastRamp.land, ...profile.coastRamp.sea] : [];
  const boundaryPalette = [profile.border, profile.seaBorder, profile.coast, ...coastPalette];
  const areaColors = new Map(Object.values(map.areas).map(area => [area.id, parseRgb(area.color)]));
  const effectAreas: Record<number, MapArea> = {};
  const comparedEffects = new Set<number>();
  const effectiveAreas = new Map<number, MapArea>();
  const changedMaterialAreas = new Set<number>(), changedColorAreas = new Set<number>();
  const pixelColumns = Int32Array.from({ length: pixels.width }, (_, px) => {
    let x = rect.x + (px + .5) / scale;
    if (map.wrapX) x = (x % map.width + map.width) % map.width;
    return x < 0 || x >= map.width ? -1 : Math.floor(x / grid);
  });
  const pixelRows = Int32Array.from({ length: pixels.height }, (_, py) => {
    const y = rect.y + (py + .5) / scale;
    return y < 0 || y >= map.height ? -1 : Math.floor(y / grid) * columns;
  });
  const effects = (area: MapArea): MapArea => override?.targetAreaIds.has(area.id)
    ? { ...area, effects: { ...area.effects, [override.key]: override.value } } : area;
  const mirror = (value: number, size: number): number => {
    const wrapped = (Math.floor(value) % (size * 2) + size * 2) % (size * 2);
    return wrapped < size ? wrapped : size * 2 - 1 - wrapped;
  };
  const material = (kind: "land" | "sea", x: number, y: number): Rgb => {
    const sampled = profile[kind], texture = textures[kind];
    const field = kind === "land" ? "landColor" : "oceanColor";
    const owner = sourceId(indexAt(x, y));
    const explicit = kind === "land" ? !!map.areaTexture : !!map.oceanTexture;
    const followsColor = explicit && (kind === 'land' ? map.style.landTextureFollowsColor : map.style.oceanTextureFollowsColor);
    const configured = !followsColor && map.style[field] === baseline.style[field] && !textureChanges[kind]
      ? localMaterial(kind, x, y, original.get(owner)?.terrain === kind ? owner : undefined) : colors[kind];
    const scaleKey = kind === "land" ? "landTextureScale" : "oceanTextureScale";
    const opacityKey = kind === "land" ? "landTextureOpacity" : "oceanTextureOpacity";
    
    const textureScale = explicit ? map.style[scaleKey] : map.style[scaleKey] / baseline.style[scaleKey];
    const opacity = textureChanges[kind] || followsColor ? explicit ? map.style[opacityKey]
      : map.style[opacityKey] / (baseline.style[opacityKey] || 1) : 1;
    const tint = textureChanges[kind] || followsColor ? kind === "land" ? map.style.landTextureTintStrength : map.style.oceanTextureTintStrength : 0;
    const asset = kind === "land" ? map.areaTexture : map.oceanTexture;
    if (texture && (asset?.textureSampling === "source" || asset?.textureSampling === "stretch")) {
      const stretch = asset.textureSampling === 'stretch';
      const bounds = asset.bounds ?? { x: 0, y: 0, width: map.width, height: map.height };
      if (stretch && (x < bounds.x || y < bounds.y || x >= bounds.x + bounds.width || y >= bounds.y + bounds.height)) return configured;
      const sx = stretch ? bounds.width / texture.width : sourceTextureScaleX(texture.width, bounds.width, textureScale, map.wrapX);
      const sy = stretch ? bounds.height / texture.height : textureScale;
      const px = (x - bounds.x) / sx - .5, py = (y - bounds.y) / sy - .5;
      const left = Math.floor(px), top = Math.floor(py), fx = px - left, fy = py - top;
      const wrap = (value: number, size: number): number => stretch ? Math.max(0, Math.min(size - 1, value)) : (value % size + size) % size;
      const indices = [
        (wrap(top, texture.height) * texture.width + wrap(left, texture.width)) * 4,
        (wrap(top, texture.height) * texture.width + wrap(left + 1, texture.width)) * 4,
        (wrap(top + 1, texture.height) * texture.width + wrap(left, texture.width)) * 4,
        (wrap(top + 1, texture.height) * texture.width + wrap(left + 1, texture.width)) * 4
      ];
      const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
      const alpha = indices.reduce((sum, p, i) => sum + texture.data[p + 3]! / 255 * weights[i]!, 0);
      return [0, 1, 2].map(c => {
        const premultiplied = indices.reduce((sum, p, i) => sum + texture.data[p + c]! * texture.data[p + 3]! / 255 * weights[i]!, 0);
        let tinted = premultiplied * (1 - tint) + tints[kind][c]! * alpha * tint;
        if (followsColor && alpha > 0) tinted = softLightTextureChannel(configured[c]!, tinted / alpha) * alpha;
        return Math.max(0, Math.min(255, configured[c]! * (1 - alpha * opacity) + tinted * opacity));
      }) as unknown as Rgb;
    }
    const density = texture && !explicit ? texture.width / sampled.textureWorldSize : 1;
    const tx = texture ? mirror(x * density / textureScale, texture.width) : 0;
    const ty = texture ? mirror(y * density / textureScale, texture.height) : 0;
    const p = texture ? (ty * texture.width + tx) * 4 : 0;
    return [0, 1, 2].map(c => {
      if (texture && followsColor) {
        const amount = opacity * texture.data[p + 3]! / 255;
        const tinted = texture.data[p + c]! * (1 - tint) + tints[kind][c]! * tint;
        return configured[c]! * (1 - amount) + softLightTextureChannel(configured[c]!, tinted) * amount;
      }
      const detail = texture ? (texture.data[p + c]! - (explicit ? configured[c]! : sampled.textureMean[c]!)) * opacity : 0;
      return Math.max(0, Math.min(255, (configured[c]! + detail) * (1 - tint) + tints[kind][c]! * tint));
    }) as unknown as Rgb;
  };
  const paintMaterials = async (distances: Float32Array | null): Promise<void> => {
  let sliceStart = performance.now();
  for (let py = 0; py < pixels.height; py++) {
  const row = pixelRows[py]!;
  if (row < 0) continue;
  for (let px = 0; px < pixels.width; px++) {
    const column = pixelColumns[px]!;
    if (column < 0) continue;
    const i = row + column;
    const pixelIndex = py * pixels.width + px;
    if (protectedPixels[pixelIndex]) continue;
    if (!repairWeights[pixelIndex]) continue;
    const owner = pixelOwners?.[pixelIndex] ?? map.areaIds[i]!;
    const area = map.areas[owner];
    if (!area) continue;
    const x = rect.x + (px + .5) / scale, y = rect.y + (py + .5) / scale;
    const distance = distances?.[pixelIndex] ?? Infinity;
    const nearCoast = Number.isFinite(distance);
    const kind = landMask[pixelIndex * 4 + 3]! >= 128 ? "land" : "sea";
    const p = (py * pixels.width + px) * 4;
    const old: Rgb = [data[p]!, data[p + 1]!, data[p + 2]!];
    
    if (!removedPixels[pixelIndex] && !source.bakedLabels.length && data[p + 3] && original.has(sourceId(i))) {
      const materialDistance = Math.min(colorDistance(old, profile.land.color), colorDistance(old, profile.sea.color));
      const boundaryPixel = boundaryPalette.some(color => colorDistance(old, color) < 30);
      if (materialDistance > 100 && !boundaryPixel) { protectedPixels[pixelIndex] = 1; continue; }
    }
    if (!map.layers.terrain) { data[p + 3] = 0; continue; }
    let target = material(kind, x, y);
    if (kind === "land" && areaVisualTerrain(area) === kind && !area.usesGlobalColor && changedColorAreas.has(area.id)) target = areaColors.get(area.id)!;
    if (nearCoast && profile.coastRamp && !coastEffectsChanged) {
      const curve = profile.coastRamp[kind], extent = kind === "land" ? profile.coastRamp.landExtent : profile.coastRamp.seaExtent;
      const d = Math.abs(distance), low = Math.min(curve.length - 1, Math.floor(d)), high = Math.min(curve.length - 1, low + 1);
      const fraction = d - Math.floor(d), weight = Math.min(1, Math.max(0, (extent - d) / 3));
      target = target.map((value, c) => value + weight * (curve[low]![c]! * (1 - fraction) + curve[high]![c]! * fraction - profile[kind].color[c]!)) as unknown as Rgb;
    }
    for (let c = 0; c < 3; c++) data[p + c] = target[c]!;
    data[p + 3] = 255;
  }
  if (performance.now() - sliceStart > 6) { await yieldToBrowser(); signal?.throwIfAborted(); sliceStart = performance.now(); }
  }
  };
  const completeSegments: BoundarySegment[] = [];
  const addedSegments: BoundarySegment[] = [];
  const addedPairs = new Set<string>();
  const repairWeights = Float32Array.from(removedPixels);
  const repairBoundaries = new Map<number, Path2D>();
  let changedCoast = false;
  const coastEffectsChanged = Object.keys(baseline.style).filter(key => key.startsWith("coast"))
    .some(key => map.style[key as keyof typeof map.style] !== baseline.style[key as keyof typeof map.style]);
  const sampledColors = [profile.border, profile.seaBorder, profile.coast];
  const sampledWidths = [profile.borderWidth, profile.seaBorderWidth, profile.coastWidth];
  const colorKeys = ["borderColor", "seaBorderColor", "coastColor"] as const;
  const widthKeys = ["borderWidth", "seaBorderWidth", "coastWidth"] as const;
  const lineKeys = ["borderLineStyle", "seaBorderLineStyle", "coastLineStyle"] as const;
  const edgeKind = (a: number, b: number, old: boolean): number => {
    if (a < 0 || b < 0 || a === b) return -1;
    const ta = old ? original.get(a)?.terrain : map.areas[a] && areaVisualTerrain(map.areas[a]!);
    const tb = old ? original.get(b)?.terrain : map.areas[b] && areaVisualTerrain(map.areas[b]!);
    if (!ta || !tb) return -1;
    return ta !== tb ? 2 : ta === "sea" ? 1 : 0;
  };
  const lineChanged = (kind: number): boolean => map.style[colorKeys[kind]!] !== baseline.style[colorKeys[kind]!]
    || map.style[widthKeys[kind]!] !== baseline.style[widthKeys[kind]!]
    || map.style[lineKeys[kind]!] !== baseline.style[lineKeys[kind]!]
    || kind === 2 && coastEffectsChanged
    || kind === 0 && (map.style.internalDashLength !== baseline.style.internalDashLength || map.style.internalDashGap !== baseline.style.internalDashGap)
    || kind === 1 && (map.style.seaInternalDashLength !== baseline.style.seaInternalDashLength || map.style.seaInternalDashGap !== baseline.style.seaInternalDashGap);
  const edge = (i: number, j: number, x: number, y: number, vertical: boolean): void => {
    const before = baseline.layers.borders ? edgeKind(sourceId(i), sourceId(j), true) : -1;
    const after = map.layers.borders ? edgeKind(map.areaIds[i]!, map.areaIds[j]!, false) : -1;
    const segment = { x1: x, y1: y, x2: x + (vertical ? 0 : grid), y2: y + (vertical ? grid : 0), kind: (["land", "sea", "coast"] as const)[after]! };
    if (after >= 0) completeSegments.push(segment);
    if (before === after && (after < 0 || !lineChanged(after))) return;
    if (before < 0 && after >= 0 && after !== 2) {
      
      
      addedSegments.push(segment);
      const a = map.areaIds[i]!, b = map.areaIds[j]!;
      addedPairs.add(`${Math.min(a, b)}:${Math.max(a, b)}`);
      return;
    }
    {
      const coast = before === 2 || after === 2;
      const radius = Math.max(grid * 2, coast ? Math.max(profile.coastRamp?.landExtent ?? 0, profile.coastRamp?.seaExtent ?? 0) + grid * 3 : Math.max(sampledWidths[Math.max(0, before)]!, sampledWidths[Math.max(0, after)]!)) + grid;
      const path = repairBoundaries.get(radius) ?? new Path2D();
      path.moveTo(x, y); path.lineTo(segment.x2, segment.y2);
      repairBoundaries.set(radius, path);
    }
    if (after === 2) changedCoast = true;
  };
  let hasMaterialChanges = false;
  let boundarySliceStart = performance.now();
  for (let y = y0; y < y1; y++) {
  for (let x = x0; x < x1; x++) {
    const i = y * columns + x;
    const area = map.areas[map.areaIds[i]!], before = original.get(sourceId(i));
    if (area) {
      const kind = areaVisualTerrain(area), field = kind === "land" ? "landColor" : "oceanColor";
      const pair = area.id * 32769 + (before?.id ?? -1) + 1;
      if (!comparedEffects.has(pair)) {
        comparedEffects.add(pair);
        const effective = effectiveAreas.get(area.id) ?? effects(area);
        effectiveAreas.set(area.id, effective);
        if (before ? !sameVisibleEffects(effective.effects, before.effects, grid, scale) : !isDefaultAreaEffects(effective.effects)) effectAreas[area.id] = effective;
      }
      const changedColor = !!before && (area.color !== before.color || area.usesGlobalColor !== before.usesGlobalColor || map.style[field] !== baseline.style[field]);
      if (changedColor) changedColorAreas.add(area.id);
      if (!before || before.terrain !== kind || changedColor || textureChanges[kind] || map.layers.terrain !== baseline.layers.terrain
        || effectAreas[area.id] && !isDefaultAreaEffects(before.effects)) {
        hasMaterialChanges = true;
        changedMaterialAreas.add(area.id);
      }
    }
    if (x + 1 < columns) edge(i, i + 1, (x + 1) * grid, y * grid, true);
    else if (map.wrapX) edge(i, y * columns, map.width, y * grid, true);
    if (x === 0 && map.wrapX) edge(y * columns + columns - 1, i, 0, y * grid, true);
    if (y + 1 < rows) edge(i, i + columns, x * grid, (y + 1) * grid, false);
  }
  if (performance.now() - boundarySliceStart > 6) { await yieldToBrowser(); signal?.throwIfAborted(); boundarySliceStart = performance.now(); }
  }
  addNativeBoundaryRepairWeights(repairWeights, pixels.width, pixels.height, rect, scale, grid, repairBoundaries);
  if (hasMaterialChanges) {
    await repairNativeAreaEffectEdges(map, pixels, allObjects, rect, scale, profile, signal);
  }
  
  const terrainGeometry = nativeArtworkTerrainGeometry(map);
  const geometry = alignNativeArtworkCoastline(terrainGeometry.coast, pixels, protectedPixels, rect, scale, grid, profile, (x, y) => {
    const cell = indexAt(x, y), area = map.areas[map.areaIds[cell]!];
    return !!area && areaVisualTerrain(area) !== original.get(sourceId(cell))?.terrain;
  });
  const { paths, joins, corrections, internal } = nativeArtworkBoundaryPaths(completeSegments, grid,
    { map, coast: geometry.coast, originalCoast: geometry.original, rect });
  const fillGeometry = nativeCoastalFillGeometry(map, rect, geometry.original, geometry.coast, internal, corrections);
  const { terrain: _terrain, ...areaGeometry } = fillGeometry;
  
  
  const geometryMap = { ...map };
  installNativeAreaFillGeometry(geometryMap, areaGeometry);
  onGeometry?.(fillGeometry);
  const hasEffects = Object.keys(effectAreas).length > 0;
  if (!hasTextureImages && !hasMaterialChanges && !hasEffects && !addedSegments.length && !repairWeights.some(weight => weight > 0)) { context.putImageData(pixels, 0, 0); return; }
  paths[2] = geometry.land;
  const maskCanvas = new OffscreenCanvas(pixels.width, pixels.height);
  const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true })!;
  maskContext.setTransform(scale, 0, 0, scale, -rect.x * scale, -rect.y * scale);
  maskContext.fill(geometry.land, "evenodd");
  const landMask = maskContext.getImageData(0, 0, pixels.width, pixels.height).data;
  maskCanvas.width = maskCanvas.height = 0;
  const pixelOwners = hasMaterialChanges || hasEffects ? nativeArtworkPixelOwners(map, rect, scale, pixels.width, pixels.height, geometry.land, geometryMap) : null;
  for (let py = 0; py < pixels.height; py++) for (let px = 0; px < pixels.width; px++) {
    if (pixelRows[py]! < 0 || pixelColumns[px]! < 0) continue;
    const i = pixelRows[py]! + pixelColumns[px]!, pixel = py * pixels.width + px;
    const kind = landMask[pixel * 4 + 3]! >= 128 ? "land" : "sea";
    const owner = pixelOwners?.[pixel] ?? map.areaIds[i]!, area = map.areas[owner];
    
    
    if (area && changedMaterialAreas.has(owner) && areaVisualTerrain(area) === kind) repairWeights[pixel] = 1;
  }
  const coast = geometry.coast;
  if (repairWeights.some(weight => weight > 0)) {
  localMaterial = nativeArtworkLocalMaterial(pixels, allObjects, rect, scale, profile,
    (x, y) => original.get(sourceId(indexAt(x, y)))?.terrain,
    (x, y) => sourceId(indexAt(x, y)));
  const distances = await nativeArtworkCoastDistances(coast, rect, pixels.width, pixels.height, scale,
    Math.max(grid, profile.coastRamp?.landExtent ?? 0, profile.coastRamp?.seaExtent ?? 0), (x, y) => {
      const px = Math.floor((x - rect.x) * scale), py = Math.floor((y - rect.y) * scale);
      return landMask[(py * pixels.width + px) * 4 + 3]! >= 128;
    }, signal, repairWeights);
  await paintMaterials(distances);
  }
  let effectPixels: Uint8Array | null = null;
  if (hasEffects) {
    const ids = new Int16Array(pixels.width * pixels.height);
    for (let y = 0; y < pixels.height; y++) for (let x = 0; x < pixels.width; x++) ids[y * pixels.width + x]
      = pixelOwners?.[y * pixels.width + x] ?? (pixelRows[y]! < 0 || pixelColumns[x]! < 0 ? -1 : map.areaIds[pixelRows[y]! + pixelColumns[x]!] ?? -1);
    effectPixels = Uint8Array.from(ids, id => effectAreas[id] ? 1 : 0);
    const filtered = await nativeArtworkEffects({ data: pixels.data, width: pixels.width, height: pixels.height,
      coordinates: { x: rect.x / grid, y: rect.y / grid, step: 1 / scale / grid, gridSize: grid } }, ids, effectAreas);
    pixels = new ImageData(filtered.data as Uint8ClampedArray<ArrayBuffer>, filtered.width, filtered.height);
  }
  context.putImageData(pixels, 0, 0);
  if (hasTextureImages) await drawTextureImageLayers(context, map, rect, scale, signal, undefined,
    createTerrainClipPaths(map, geometry.land));
  context.save(); context.scale(scale, scale); context.translate(-rect.x, -rect.y);
  context.lineJoin = "round"; context.lineCap = "round";
  if (changedCoast && coastEffectsChanged) {
    const land = geometry.land, sea = new Path2D();
    sea.rect(rect.x, rect.y, rect.width, rect.height); sea.addPath(land);
    const effectCanvas = new OffscreenCanvas(context.canvas.width, context.canvas.height);
    try {
      const effectContext = effectCanvas.getContext("2d");
      if (!effectContext) throw new Error("Cannot allocate coastline effect tile");
      const draw = (mask: Path2D, color: string, width: number, opacity: number, offset: number): void => {
        effectContext.reset(); effectContext.scale(scale, scale); effectContext.translate(-rect.x, -rect.y); effectContext.clip(mask, "evenodd");
        strokeCoastEffectBands(effectContext, paths[2]!, color, [{ range: width, opacity }], offset, map.style.coastEffectMode === "gradient");
        context.save(); context.setTransform(1, 0, 0, 1, 0, 0); context.drawImage(effectCanvas, 0, 0); context.restore();
      };
      if (map.style.coastShadowEnabled) draw(sea, map.style.coastShadowColor, map.style.coastShadowWidth, map.style.coastShadowOpacity, map.style.coastShadowOffset);
      if (map.style.coastGlowEnabled) draw(map.style.coastGlowPlacement === "inner" ? land : sea,
        map.style.coastGlowColor, map.style.coastGlowWidth, map.style.coastGlowOpacity, map.style.coastGlowOffset);
    } finally { effectCanvas.width = effectCanvas.height = 0; }
  }
  for (let kind = 0; kind < 3; kind++) {
    if (!map.layers.borders || kind === 2 && profile.coastRamp && !coastEffectsChanged && !hasTextureImages) continue;
    const colorKey = colorKeys[kind]!, widthKey = widthKeys[kind]!, line = map.style[lineKeys[kind]!];
    context.strokeStyle = map.style[colorKey] === baseline.style[colorKey] ? rgbCss(sampledColors[kind]!) : map.style[colorKey];
    context.lineWidth = map.style[widthKey] === baseline.style[widthKey] ? sampledWidths[kind]! : map.style[widthKey];
    if (context.lineWidth <= 0) continue;
    context.save();
    if (kind === 0) context.clip(geometry.land, "evenodd");
    if (kind === 1) {
      const sea = new Path2D(); sea.rect(rect.x, rect.y, rect.width, rect.height); sea.addPath(geometry.land);
      context.clip(sea, "evenodd");
    }
    context.setLineDash(line === "dashed" ? kind === 1 ? [map.style.seaInternalDashLength, map.style.seaInternalDashGap]
      : [map.style.internalDashLength, map.style.internalDashGap] : []);
    context.stroke(paths[kind]!);
    context.setLineDash([]);
    context.stroke(joins[kind]!);
    context.restore();
  }
  context.restore();
  const result = context.getImageData(0, 0, pixels.width, pixels.height);
  const resultWords = new Uint32Array(result.data.buffer), retainedWords = new Uint32Array(retained.buffer);
  const filteredWords = new Uint32Array(pixels.data.buffer);
  for (let i = 0; i < protectedPixels.length; i++) {
    const p = i * 4;
    
    const textureCoversPixel = textureLand && landMask[p + 3]! > 0 || textureSea && landMask[p + 3]! < 255;
    const weight = protectedPixels[i] ? 0 : textureCoversPixel ? 1 : repairWeights[i]!;
    const keepEffect = effectPixels?.[i] && !protectedPixels[i];
    if (weight === 0) { resultWords[i] = keepEffect ? filteredWords[i]! : retainedWords[i]!; continue; }
    if (weight === 1) continue;
    for (let c = 0; c < 4; c++) result.data[p + c] = result.data[p + c]! * weight
      + (keepEffect ? pixels.data[p + c]! : retained[p + c]!) * (1 - weight);
  }
  context.putImageData(result, 0, 0);
  if (addedSegments.length && map.layers.borders) {
    const added = nativeArtworkBoundaryPaths(addedSegments, grid, { map, rect, coast: geometry.coast,
      originalCoast: geometry.original, addedPairs });
    context.save(); context.scale(scale, scale); context.translate(-rect.x, -rect.y);
    context.lineJoin = 'round'; context.lineCap = 'round';
    for (const kind of [0, 1] as const) {
      const colorKey = colorKeys[kind], widthKey = widthKeys[kind];
      context.strokeStyle = map.style[colorKey] === baseline.style[colorKey] ? rgbCss(sampledColors[kind]!) : map.style[colorKey];
      context.lineWidth = map.style[widthKey] === baseline.style[widthKey] ? sampledWidths[kind]! : map.style[widthKey];
      if (context.lineWidth <= 0) continue;
      context.save();
      const clip = kind === 0 ? geometry.land : new Path2D();
      if (kind === 1) { clip.rect(rect.x, rect.y, rect.width, rect.height); clip.addPath(geometry.land); }
      context.clip(clip, 'evenodd');
      context.setLineDash(map.style[lineKeys[kind]] === 'dashed' ? kind === 0
        ? [map.style.internalDashLength, map.style.internalDashGap] : [map.style.seaInternalDashLength, map.style.seaInternalDashGap] : []);
      context.stroke(added.paths[kind]!); context.setLineDash([]); context.stroke(added.joins[kind]!);
      context.restore();
    }
    context.restore();
    if (protectedPixels.some(Boolean) || hasTextureImages || repairWeights.some(weight => weight > 0)) {
      const ink = context.getImageData(0, 0, pixels.width, pixels.height), words = new Uint32Array(ink.data.buffer);
      for (let i = 0; i < protectedPixels.length; i++) {
        const p = i * 4;
        const textureCovers = textureLand && landMask[p + 3]! > 0 || textureSea && landMask[p + 3]! < 255;
        const weight = protectedPixels[i] || textureCovers ? 0 : 1 - repairWeights[i]!;
        if (weight === 0) words[i] = resultWords[i]!;
        else if (weight !== 1) for (let c = 0; c < 4; c++) ink.data[p + c] = ink.data[p + c]! * weight + result.data[p + c]! * (1 - weight);
      }
      context.putImageData(ink, 0, 0);
    }
  }
}
