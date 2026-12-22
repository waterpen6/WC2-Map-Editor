import {
  NATIVE_GRID_SIZE,
  PROJECT_FORMAT_VERSION,
  type AreaAnchors,
  type MapArea,
  type MapContentVisualLayer,
  type MapDocument,
  type MapObjectGroup,
  type PaintVisualLayer,
  type MapVisualLayer,
  type MapProject,
  type MapStyle,
  type Point
} from "./types";
import { createPaintStroke, normalizePaintStrokeSettings } from "./paint";
import { assertImageLayerBounds, assertImageTextureTerrain } from "./image-layers";
import { getMapSizePreset, DEFAULT_MAP_SIZE_PRESET_ID } from "./map-size-presets";
import { normalizeMapDimensions } from "./limits";
import { DEFAULT_AREA_EFFECTS, normalizeAreaEffects } from "./area-effects";
import { normalizeBoundaryPlacement, normalizeMapObjectBoundaryPlacement } from "./map-object-order";
import {
  coalesceMapVectorBoundaries,
  normalizeMapVectorAreaShapes
} from "./vector-topology-normalization";
import { t } from "@wc2/i18n";
import { createSeparatedAreaAnchors } from "./area-anchors";

export const DEFAULT_MAP_STYLE: MapStyle = {
  oceanColor: "#343c58",
  landColor: "#cdbd9e",
  borderColor: "#6b6255",
  borderWidth: 0.9,
  borderLineStyle: "dashed",
  internalDashLength: 7,
  internalDashGap: 5,
  seaBorderColor: "#7985a3",
  seaBorderWidth: 0.9,
  seaBorderLineStyle: "dashed",
  seaInternalDashLength: 7,
  seaInternalDashGap: 5,
  coastColor: "#40382d",
  coastWidth: 2.25,
  coastLineStyle: "solid",
  coastEffectMode: "solid",
  coastGlowEnabled: true,
  coastGlowPlacement: "outer",
  coastGlowColor: "#7dbebe",
  coastGlowWidth: 8,
  coastGlowOffset: 0,
  coastGlowOpacity: 0.3,
  coastShadowEnabled: true,
  coastShadowColor: "#131f2b",
  coastShadowWidth: 14,
  coastShadowOffset: 0,
  coastShadowOpacity: 0.3,
  landTextureOpacity: 0.42,
  landTextureScale: 0.62,
  landTextureTint: "#cdbd9e",
  landTextureTintStrength: 0,
  oceanTextureOpacity: 1,
  oceanTextureScale: 0.62,
  oceanTextureTint: "#343c58",
  oceanTextureTintStrength: 0,
  selectedColor: "#e3a04a",
  blockedColor: "#b74632",
  labelColor: "#d8cbb3",
  labelStrokeColor: "#343443",
  objectBoundaryPlacement: "above"
};

export const DEFAULT_GENERATED_MAP_STYLE: MapStyle = {
  ...DEFAULT_MAP_STYLE,
  oceanColor: "#7898ad",
  oceanTextureTint: "#7898ad",
  oceanTextureOpacity: 0.45,
  oceanTextureFollowsColor: true,
  seaBorderColor: "#324c60",
  seaBorderWidth: 1.2
};

const AREA_COLORS = [
  "#c8b79b",
  "#cab99d",
  "#c5b395",
  "#cebda1",
  "#c3b092",
  "#d0c0a5",
  "#c7b598",
  "#ccbaa0"
];

export function isDefaultGeneratedAreaColor(color: string): boolean {
  return color === DEFAULT_MAP_STYLE.landColor || AREA_COLORS.includes(color);
}

export function createUid(prefix = "id"): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function snapDimension(value: number): number {
  const normalized = Math.max(NATIVE_GRID_SIZE, Math.round(value));
  return Math.ceil(normalized / NATIVE_GRID_SIZE) * NATIVE_GRID_SIZE;
}

export function createDefaultAnchors(center: Point): AreaAnchors {
  return createSeparatedAreaAnchors(center);
}

export function createArea(id: number, center: Point, color?: string): MapArea {
  return {
    id,
    name: t("common.area", { id }),
    color: color ?? AREA_COLORS[id % AREA_COLORS.length] ?? DEFAULT_MAP_STYLE.landColor,
    usesGlobalColor: color === undefined,
    terrain: "land",
    type: "normal",
    tax: 0,
    industry: 0,
    bounds: { x: center.x, y: center.y, width: NATIVE_GRID_SIZE, height: NATIVE_GRID_SIZE },
    anchors: createDefaultAnchors(center),
    tags: [],
    effects: { ...DEFAULT_AREA_EFFECTS }
  };
}

export function createMapContentLayer(mapUid: string): MapContentVisualLayer {
  return {
    id: `${mapUid}-content`,
    kind: "map",
    name: t("layer.mapContent"),
    visible: true,
    opacity: 1,
    vectorBoundaries: [],
    vectorAreaShapes: []
  };
}

export function createDefaultVisualLayers(
  mapUid: string,
  background?: MapDocument["background"],
  backgroundVisible = true
): MapVisualLayer[] {
  const layers: MapVisualLayer[] = [];
  if (background) {
    layers.push({
      id: `${mapUid}-source`,
      kind: "image",
      name: background.name,
      visible: backgroundVisible,
      opacity: 1,
      asset: { ...background }
    });
  }
  layers.push(createMapContentLayer(mapUid));
  return layers;
}

function normalizeVisualLayers(map: MapDocument): MapVisualLayer[] {
  const source = Array.isArray(map.visualLayers) ? [...map.visualLayers] : [];
  const normalized: MapVisualLayer[] = [];
  let hasMapLayer = false;
  for (const layer of source) {
    if (!layer || typeof layer !== "object") continue;
    if (layer.kind === "map") {
      if (hasMapLayer) continue;
      hasMapLayer = true;
      normalized.push({
        ...layer,
        id: layer.id || `${map.uid}-content`,
        kind: "map",
        ...(layer.sourceCoastVersion === undefined ? {} : { sourceCoastVersion: layer.sourceCoastVersion }),
        name: layer.name || t("layer.mapContent"),
        visible: layer.visible !== false,
        opacity: Math.max(0, Math.min(1, Number.isFinite(layer.opacity) ? layer.opacity : 1)),
        vectorBoundaries: (layer.sourceCoastVersion ?? 0) >= 8 ? normalizeVectorBoundaries(layer.vectorBoundaries)
          : coalesceMapVectorBoundaries(normalizeVectorBoundaries(layer.vectorBoundaries)),
        vectorAreaShapes: (layer.sourceCoastVersion ?? 0) >= 8 ? normalizeVectorAreaShapes(layer.vectorAreaShapes, true)
          : normalizeMapVectorAreaShapes(normalizeVectorAreaShapes(layer.vectorAreaShapes))
      });
      continue;
    }
    if (layer.kind === "image" && layer.asset?.dataUrl) {
      if (layer.bounds !== undefined) assertImageLayerBounds(layer.bounds);
      if (layer.texture !== undefined && typeof layer.texture !== "boolean") throw new Error("图片纹理标记无效。");
      if (layer.textureTerrain !== undefined) assertImageTextureTerrain(layer.textureTerrain);
      normalized.push({
        ...layer,
        ...(layer.bounds ? { bounds: { ...layer.bounds } } : {}),
        visible: layer.visible !== false,
        opacity: Math.max(0, Math.min(1, Number.isFinite(layer.opacity) ? layer.opacity : 1)),
        asset: { ...layer.asset }
      });
      continue;
    }
    if (layer.kind === "linework") {
      normalized.push({
        ...layer,
        visible: layer.visible !== false,
        opacity: Math.max(0, Math.min(1, Number.isFinite(layer.opacity) ? layer.opacity : 1)),
        strokes: Array.isArray(layer.strokes) ? layer.strokes.map((stroke, index) => {
          const points = Array.isArray(stroke.points) ? structuredClone(stroke.points) : [];
          const xs = points.map((point) => point.x);
          const ys = points.map((point) => point.y);
          const minX = xs.length ? Math.min(...xs) : 0;
          const minY = ys.length ? Math.min(...ys) : 0;
          const maxX = xs.length ? Math.max(...xs) : minX;
          const maxY = ys.length ? Math.max(...ys) : minY;
          return {
            ...stroke,
            id: stroke.id || `stroke-${index}`,
            points,
            bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
            closed: stroke.closed === true
          };
        }).filter((stroke) => stroke.points.length >= 2) : []
      });
      continue;
    }
    if (layer.kind === "paint") {
      const paintLayer = layer as PaintVisualLayer;
      normalized.push({
        ...paintLayer,
        visible: paintLayer.visible !== false,
        opacity: Math.max(0, Math.min(1, Number.isFinite(paintLayer.opacity) ? paintLayer.opacity : 1)),
        strokes: Array.isArray(paintLayer.strokes)
          ? paintLayer.strokes.slice(0, 5000).flatMap((stroke, index) => {
              const points = Array.isArray(stroke.points) ? stroke.points.slice(0, 20_000) : [];
              const normalizedStroke = createPaintStroke(
                stroke.id || `paint-stroke-${index}`,
                points,
                normalizePaintStrokeSettings(stroke)
              );
              return normalizedStroke ? [{ ...stroke, ...normalizedStroke }] : [];
            })
          : []
      });
    }
  }
  if (!hasMapLayer) normalized.push(createMapContentLayer(map.uid));
  if (!normalized.some((layer) => layer.kind === "image") && map.background) {
    normalized.unshift(...createDefaultVisualLayers(map.uid, map.background, map.layers.background).filter((layer) => layer.kind === "image"));
  }
  return normalized;
}

function normalizeVectorBoundaries(value: unknown): MapContentVisualLayer["vectorBoundaries"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate, index) => {
    if (!candidate || typeof candidate !== "object") return [];
    const source = candidate as Partial<MapContentVisualLayer["vectorBoundaries"][number]>;
    const points = normalizeVectorPoints(source.points, 2);
    if (points.length < 2 || !Number.isInteger(source.areaA) || !Number.isInteger(source.areaB)) return [];
    return [{
      ...source,
      id: typeof source.id === "string" && source.id ? source.id : `boundary-${index}`,
      areaA: source.areaA!,
      areaB: source.areaB!,
      points,
      bounds: boundsOfPoints(points),
      closed: source.closed === true
    }];
  });
}

function normalizeVectorAreaShapes(value: unknown, retainEmpty = false): MapContentVisualLayer["vectorAreaShapes"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const source = candidate as Partial<MapContentVisualLayer["vectorAreaShapes"][number]>;
    if (!Number.isInteger(source.areaId) || !Array.isArray(source.loops)) return [];
    const loops = source.loops
      .map((loop) => normalizeVectorPoints(loop, 3))
      .filter((loop) => loop.length >= 3);
    return loops.length || retainEmpty && source.loops.length === 0 ? [{ ...source, areaId: source.areaId!, loops }] : [];
  });
}

function normalizeVectorPoints(value: unknown, minimum: number): Point[] {
  if (!Array.isArray(value)) return [];
  if (Object.isFrozen(value) && value.length >= minimum && value.every(point => point
    && Object.isFrozen(point) && Number.isFinite(point.x) && Number.isFinite(point.y))) return value;
  const points = value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const point = candidate as Partial<Point>;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return [];
    return [{ ...point, x: point.x!, y: point.y! }];
  });
  return points.length >= minimum ? points : [];
}

function boundsOfPoints(points: readonly Point[]): MapContentVisualLayer["vectorBoundaries"][number]["bounds"] {
  let minX = points[0]?.x ?? 0;
  let minY = points[0]?.y ?? 0;
  let maxX = minX;
  let maxY = minY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

const DEFAULT_MAP_SIZE = getMapSizePreset(DEFAULT_MAP_SIZE_PRESET_ID);

export function createMapDocument(
  mapId: number,
  name = t("common.mapPrefix", { id: mapId }),
  width = DEFAULT_MAP_SIZE.width,
  height = DEFAULT_MAP_SIZE.height,
  initialAreaIds?: Int16Array
): MapDocument {
  const { width: normalizedWidth, height: normalizedHeight } = normalizeMapDimensions(width, height);
  const cellCount = (normalizedWidth / NATIVE_GRID_SIZE) * (normalizedHeight / NATIVE_GRID_SIZE);
  if (initialAreaIds && initialAreaIds.length !== cellCount) {
    throw new RangeError("Initial area raster size does not match map dimensions");
  }
  
  const areaIds = initialAreaIds ?? new Int16Array(cellCount);
  if (!initialAreaIds) areaIds.fill(-1);
  const uid = createUid("map");
  return {
    uid,
    mapId,
    name,
    width: normalizedWidth,
    height: normalizedHeight,
    gridSize: NATIVE_GRID_SIZE,
    wrapX: true,
    areaIds,
    areas: {},
    adjacency: {},
    blockedEdges: [],
    labels: [],
    labelGroups: [],
    annotations: [],
    annotationGroups: [],
    annotationAssets: [],
    layers: {
      background: true,
      terrain: true,
      borders: true,
      annotations: true,
      labels: true
    },
    visualLayers: createDefaultVisualLayers(uid),
    style: { ...DEFAULT_MAP_STYLE }
  };
}

export function createProject(name = t("common.projectUntitled")): MapProject {
  const now = new Date().toISOString();
  return {
    formatVersion: PROJECT_FORMAT_VERSION,
    id: createUid("project"),
    name,
    activeMapId: 1,
    maps: [createMapDocument(1)],
    createdAt: now,
    updatedAt: now
  };
}

export function cloneMapState(map: MapDocument): MapDocument {
  const legacyMap = map as unknown as MapDocument & {
    semanticGroups?: unknown;
    landmarks?: unknown;
    symbols?: unknown;
    layers?: Partial<MapDocument["layers"]> & { buildings?: boolean };
  };
  const {
    background,
    sourceMask,
    sourceColorGrid,
    areaTexture,
    oceanTexture,
    textureLibrary,
    nativeVisuals,
    legacyPackage,
    roundtrip,
    annotationAssets,
    visualLayers,
    ...currentMap
  } = legacyMap;
  const clone = structuredClone(currentMap) as MapDocument;
  clone.blockedEdges ??= [];
  if (roundtrip) clone.roundtrip = { ...roundtrip, transform: { ...roundtrip.transform } };
  clone.visualLayers = Array.isArray(visualLayers) ? [...visualLayers] : [];
  clone.annotationAssets = Array.isArray(annotationAssets)
    ? annotationAssets.map((asset) => ({ ...asset }))
    : [];
  if (background) clone.background = { ...background };
  if (sourceMask) clone.sourceMask = { ...sourceMask };
  if (sourceColorGrid) clone.sourceColorGrid = { ...sourceColorGrid };
  if (areaTexture) clone.areaTexture = { ...areaTexture };
  if (oceanTexture) clone.oceanTexture = { ...oceanTexture };
  if (Array.isArray(textureLibrary)) clone.textureLibrary = textureLibrary.map((entry) => ({ ...entry }));
  if (nativeVisuals) clone.nativeVisuals = {
    ...nativeVisuals,
    
    files: nativeVisuals.files.map(file => ({ ...file })),
    bakedLabels: structuredClone(nativeVisuals.bakedLabels),
    bakedAnnotations: structuredClone(nativeVisuals.bakedAnnotations)
  };
  if (legacyPackage) clone.legacyPackage = {
    version: legacyPackage.version,
    files: legacyPackage.files.map(file => ({ ...file }))
  };
  clone.areas = Object.fromEntries(Object.entries(clone.areas ?? {}).map(([id, area]) => [id, {
    ...area,
    usesGlobalColor: typeof area.usesGlobalColor === "boolean"
      ? area.usesGlobalColor
      : isDefaultGeneratedAreaColor(area.color),
    effects: { ...area.effects, ...normalizeAreaEffects(area.effects) }
  }]));
  clone.labelGroups = normalizeObjectGroups(clone.labelGroups);
  clone.annotationGroups = normalizeObjectGroups(clone.annotationGroups);
  const labelGroupIds = new Set(clone.labelGroups.map((group) => group.id));
  const annotationGroupIds = new Set(clone.annotationGroups.map((group) => group.id));
  clone.labels = (Array.isArray(clone.labels) ? clone.labels : []).map((label) => ({
    ...label,
    groupId: typeof label.groupId === "string" && labelGroupIds.has(label.groupId) ? label.groupId : null,
    boundaryPlacement: normalizeMapObjectBoundaryPlacement(label.boundaryPlacement),
    scaleX: finiteOr(label.scaleX, 1),
    scaleY: finiteOr(label.scaleY, 1),
    skewX: finiteOr(label.skewX, 0),
    skewY: finiteOr(label.skewY, 0),
    bend: finiteOr(label.bend, 0),
    opacity: finiteOr(label.opacity, 1)
  }));
  clone.annotations = (Array.isArray(clone.annotations) ? clone.annotations : []).map((annotation) => ({
    ...annotation,
    groupId: typeof annotation.groupId === "string" && annotationGroupIds.has(annotation.groupId)
      ? annotation.groupId
      : null,
    boundaryPlacement: normalizeMapObjectBoundaryPlacement(annotation.boundaryPlacement),
    scaleX: finiteOr(annotation.scaleX, 1),
    scaleY: finiteOr(annotation.scaleY, 1),
    skewX: finiteOr(annotation.skewX, 0),
    skewY: finiteOr(annotation.skewY, 0),
    bend: finiteOr(annotation.bend, 0),
    opacity: finiteOr(annotation.opacity, 1)
  }));
  clone.annotationAssets = Array.isArray(clone.annotationAssets) ? clone.annotationAssets : [];
  clone.layers = {
    ...legacyMap.layers,
    background: legacyMap.layers?.background !== false,
    terrain: legacyMap.layers?.terrain !== false,
    borders: legacyMap.layers?.borders !== false,
    annotations: legacyMap.layers?.annotations ?? legacyMap.layers?.buildings ?? true,
    labels: legacyMap.layers?.labels !== false
  };
  clone.visualLayers = normalizeVisualLayers(clone);
  const primaryImage = clone.visualLayers.find((layer) => layer.kind === "image");
  if (primaryImage?.kind === "image") clone.background = { ...primaryImage.asset };
  else delete clone.background;
  clone.style = {
    ...DEFAULT_MAP_STYLE,
    ...clone.style,
    objectBoundaryPlacement: normalizeBoundaryPlacement(
      clone.style?.objectBoundaryPlacement,
      DEFAULT_MAP_STYLE.objectBoundaryPlacement
    )
  };
  return clone;
}

export function restoreGeneratedSeaBorderContrast(map: MapDocument): void {
  
  const seaStrokeKeys = ["seaBorderColor", "seaBorderWidth", "seaBorderLineStyle", "seaInternalDashLength", "seaInternalDashGap"] as const;
  if (!map.nativeVisuals && map.imageImport?.mode === "smart"
    && map.style.oceanColor === DEFAULT_GENERATED_MAP_STYLE.oceanColor
    && map.style.oceanTextureTint === DEFAULT_GENERATED_MAP_STYLE.oceanTextureTint
    && map.style.oceanTextureFollowsColor === true
    && seaStrokeKeys.every(key => map.style[key] === DEFAULT_MAP_STYLE[key])) {
    map.style = { ...map.style,
      seaBorderColor: DEFAULT_GENERATED_MAP_STYLE.seaBorderColor,
      seaBorderWidth: DEFAULT_GENERATED_MAP_STYLE.seaBorderWidth };
  }
}

function normalizeObjectGroups(value: unknown): MapObjectGroup[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const groups: MapObjectGroup[] = [];
  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object") continue;
    const group = candidate as Partial<MapObjectGroup>;
    if (typeof group.id !== "string" || typeof group.name !== "string" || ids.has(group.id)) continue;
    ids.add(group.id);
    groups.push({ id: group.id, name: group.name });
  }
  return groups;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function cloneMap(map: MapDocument): MapDocument {
  const clone = cloneMapState(map);
  clone.uid = createUid("map");
  return clone;
}

export function cloneProject(project: MapProject): MapProject {
  return {
    ...project,
    formatVersion: project.formatVersion,
    id: project.id,
    name: project.name,
    activeMapId: project.activeMapId,
    maps: project.maps.map(cloneMapState),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt
  };
}
