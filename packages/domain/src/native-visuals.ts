import { resolveMapObjectBoundaryPlacement } from "./map-object-order";
import type { MapAnnotation, MapArea, MapDocument, MapLabel, NativeVisualFile, NativeVisualSource } from "./types";


export const NATIVE_ARTWORK_RENDERER_VERSION = 4;

export function needsNativeBoundaryUpgrade(source: NativeVisualSource | undefined): boolean {
  
  
  return !!source && (source.artworkRepairVersion === 1
    || source.rendererVersion !== undefined && source.rendererVersion < NATIVE_ARTWORK_RENDERER_VERSION);
}

export function nativeVisualTransform(map: MapDocument) {
  const source = map.nativeVisuals!;
  const rect = source.canvasBounds ?? { x: 0, y: 0, width: map.width, height: map.height };
  return { scaleX: rect.width / source.width, scaleY: rect.height / source.height, offsetX: rect.x, offsetY: rect.y };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  });
}

export function nativeVisualAppearance(map: MapDocument): string {
  const { selectedColor: _selected, blockedColor: _blocked, labelColor: _label,
    labelStrokeColor: _stroke, ...style } = map.style;
  return stableJson({
    style,
    layers: { terrain: map.layers.terrain, borders: map.layers.borders, background: map.layers.background },
    areas: Object.values(map.areas).map(({ id, color, usesGlobalColor, terrain, visualTerrain, bounds, effects }) =>
      ({ id, color, usesGlobalColor, terrain: visualTerrain ?? terrain, bounds, effects })).sort((a, b) => a.id - b.id),
    visualLayers: map.visualLayers.filter(layer => layer.kind === "map" || layer.kind !== "paint" || layer.strokes.length > 0)
      .map(({ id: _id, name: _name, ...layer }) => layer),
    areaTexture: map.areaTexture?.dataUrl ?? null,
    oceanTexture: map.oceanTexture?.dataUrl ?? null,
    ...(map.areaTexture?.textureSampling ? { landTextureSampling: map.areaTexture.textureSampling } : {}),
    ...(map.oceanTexture?.textureSampling ? { oceanTextureSampling: map.oceanTexture.textureSampling } : {})
  });
}

export function captureNativeVisualSource(map: MapDocument, files: NativeVisualFile[]): NativeVisualSource {
  return {
    version: 1, mapId: map.mapId, width: map.width, height: map.height,
    gridSize: map.gridSize, wrapX: map.wrapX, areaIds: map.areaIds.slice(),
    appearance: nativeVisualAppearance(map), bakedLabels: structuredClone(map.labels),
    bakedAnnotations: structuredClone(map.annotations), files
  };
}

interface NativeVisualBaseline {
  style: MapDocument["style"]; areas: MapArea[]; layers: Record<string, boolean>; visualLayers: unknown[];
  areaTexture?: string | null; oceanTexture?: string | null;
  landTextureSampling?: "source" | "features"; oceanTextureSampling?: "source" | "features";
}

const baselineCache = new WeakMap<NativeVisualSource, { appearance: string; value: NativeVisualBaseline }>();



export function nativeVisualBaseline(source: NativeVisualSource): NativeVisualBaseline {
  const cached = baselineCache.get(source);
  if (cached?.appearance === source.appearance) return cached.value;
  const value = JSON.parse(source.appearance);
  if (!value || typeof value !== "object" || !value.style || !Array.isArray(value.areas)
    || !value.layers || !Array.isArray(value.visualLayers)) throw new Error("Invalid native artwork baseline");
  baselineCache.set(source, { appearance: source.appearance, value });
  return value;
}

export function adoptNativeArtworkStyle(map: MapDocument, style: Partial<MapDocument["style"]>): boolean {
  if (!map.nativeVisuals) return false;
  const original = nativeVisualBaseline(map.nativeVisuals);
  const baseline = { ...original, style: { ...original.style } };
  let changed = false;
  for (const key of Object.keys(style) as Array<keyof MapDocument["style"]>) {
    const value = style[key];
    if (value === undefined || value === baseline.style[key]) continue;
    if (map.style[key] === baseline.style[key]) Object.assign(map.style, { [key]: value });
    Object.assign(baseline.style, { [key]: value });
    changed = true;
  }
  if (changed) {
    const source = map.nativeVisuals;
    const appearance = stableJson(baseline);
    
    
    if (source.recovery?.appearance === source.appearance) source.recovery = { ...source.recovery, appearance };
    source.appearance = appearance;
  }
  return changed;
}

export function bakedObjectMatches(before: MapLabel | MapAnnotation, after: MapLabel | MapAnnotation, sx: number, sy: number): boolean {
  const projection = (object: MapLabel | MapAnnotation, x: number, y: number): object => {
    const { position, rotation, scaleX, scaleY, skewX, skewY, groupId: _group, ...properties } = object;
    const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    const kx = Math.tan(skewX * Math.PI / 180), ky = Math.tan(skewY * Math.PI / 180);
    const matrix = [x * (c - s * ky) * scaleX, y * (s + c * ky) * scaleX,
      x * (c * kx - s) * scaleY, y * (s * kx + c) * scaleY, position.x * x, position.y * y]
      .map(value => Math.round(value * 1e6) / 1e6);
    return { ...properties, matrix };
  };
  return stableJson(projection(before, sx, sy)) === stableJson(projection(after, 1, 1));
}

export function nativeVisualObjectChanges(map: MapDocument): { labels: Set<string>; annotations: Set<string> } {
  const result = { labels: new Set<string>(), annotations: new Set<string>() };
  const source = map.nativeVisuals;
  if (!source) return result;
  const transform = nativeVisualTransform(map);
  const originalPlacement = nativeVisualBaseline(source).style.objectBoundaryPlacement ?? "above";
  for (const [key, baked, current, visible] of [
    ["labels", source.bakedLabels, map.labels, map.layers.labels],
    ["annotations", source.bakedAnnotations, map.annotations, map.layers.annotations]
  ] as const) {
    const objects = new Map<string, MapLabel | MapAnnotation>(current.map(item => [item.id, item]));
    for (const original of baked) {
      const next = objects.get(original.id);
      const translated = next && { ...next, position: { x: next.position.x - transform.offsetX, y: next.position.y - transform.offsetY } };
      if (!visible || !next || !translated || !bakedObjectMatches(original, translated, transform.scaleX, transform.scaleY)
        || resolveMapObjectBoundaryPlacement(next.boundaryPlacement, map.style.objectBoundaryPlacement)
          !== resolveMapObjectBoundaryPlacement(original.boundaryPlacement, originalPlacement)) result[key].add(original.id);
    }
  }
  return result;
}


export function nativeVisualChangeReason(map: MapDocument): "terrain" | "baked-objects" | "object-placement" | null {
  const source = map.nativeVisuals;
  if (!source) return null;
  const baseline = nativeVisualBaseline(source);
  const supported = new Set(["objectBoundaryPlacement", "landColor", "oceanColor", "borderColor", "borderWidth", "borderLineStyle",
    "internalDashLength", "internalDashGap", "seaBorderColor", "seaBorderWidth", "seaBorderLineStyle",
    "seaInternalDashLength", "seaInternalDashGap", "coastColor", "coastWidth", "coastLineStyle",
    "landTextureOpacity", "landTextureScale", "landTextureTint", "landTextureTintStrength",
    "oceanTextureOpacity", "oceanTextureScale", "oceanTextureTint", "oceanTextureTintStrength",
    "landTextureFollowsColor", "oceanTextureFollowsColor",
    "coastEffectMode", "coastGlowEnabled", "coastGlowPlacement", "coastGlowColor", "coastGlowWidth", "coastGlowOffset", "coastGlowOpacity",
    "coastShadowEnabled", "coastShadowColor", "coastShadowWidth", "coastShadowOffset", "coastShadowOpacity"]);
  const otherStyle = (style: object): object => Object.fromEntries(Object.entries(style).filter(([key]) => !supported.has(key)));
  const { selectedColor: _selected, blockedColor: _blocked, labelColor: _label,
    labelStrokeColor: _stroke, ...style } = map.style;
  if (stableJson(otherStyle(baseline.style)) !== stableJson(otherStyle(style))) return "terrain";
  return null;
}

export function nativeVisualOverlays(map: MapDocument, changes = nativeVisualObjectChanges(map)): MapDocument {
  const source = map.nativeVisuals;
  if (!source) return map;
  const labels = new Set(source.bakedLabels.map(label => label.id));
  const annotations = new Set(source.bakedAnnotations.map(annotation => annotation.id));
  return { ...map, labels: map.labels.filter(label => !labels.has(label.id) || changes.labels.has(label.id)),
    annotations: map.annotations.filter(annotation => !annotations.has(annotation.id) || changes.annotations.has(annotation.id)) };
}

export function nativeVisualForeground(map: MapDocument): MapDocument {
  const overlay = nativeVisualOverlays(map);
  const above = (item: MapLabel | MapAnnotation): boolean => resolveMapObjectBoundaryPlacement(item.boundaryPlacement, map.style.objectBoundaryPlacement) === "above";
  return { ...overlay, labels: overlay.labels.filter(above), annotations: overlay.annotations.filter(above) };
}

export type NativeTerrainAppearance = Pick<MapArea, "visualTerrain" | "usesGlobalColor">;



export function nativeVisualTerrainRecovery(map: MapDocument): Record<number, NativeTerrainAppearance> | null {
  const source = map.nativeVisuals;
  if (!source || source.editable) return null;
  let baseline: unknown;
  try { baseline = JSON.parse(source.appearance); }
  catch { return null; }
  if (!baseline || typeof baseline !== "object" || !("areas" in baseline) || !Array.isArray(baseline.areas)) return null;
  const areas = { ...map.areas };
  const patches: Record<number, NativeTerrainAppearance> = {};
  for (const original of baseline.areas) {
    if (!original || typeof original !== "object" || !Number.isInteger(original.id)
      || !["land", "sea"].includes(original.terrain) || typeof original.usesGlobalColor !== "boolean") return null;
    const current = areas[original.id];
    if (!current) return null;
    if ((current.visualTerrain ?? current.terrain) === original.terrain && current.usesGlobalColor === original.usesGlobalColor) continue;
    const patch: NativeTerrainAppearance = { visualTerrain: original.terrain, usesGlobalColor: original.usesGlobalColor };
    patches[current.id] = patch;
    areas[current.id] = { ...current, ...patch };
  }
  if (!Object.keys(patches).length || nativeVisualChangeReason({ ...map, areas }) !== null) return null;
  return patches;
}
