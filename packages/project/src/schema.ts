import {
  MAX_NATIVE_AREA_COUNT,
  MAX_IMAGE_MINIMUM_CELLS,
  MAX_IMAGE_MINIMUM_PIXELS,
  MAX_IMAGE_COLOR_TOLERANCE,
  MAX_NATIVE_AREA_ID,
  MIN_AREA_TAX,
  MAX_AREA_TAX,
  MAX_MAP_ID,
  MAX_PROJECT_MAPS,
  MIN_MAP_OBJECT_SCALE,
  NATIVE_GRID_SIZE,
  PROJECT_FORMAT_VERSION,
  assertMapDimensions,
  createArea,
  createUid,
  isDefaultGeneratedAreaColor,
  normalizeAreaEffects,
  coalesceMapVectorBoundaries,
  normalizeMapVectorAreaShapes,
  parseOneWayEdges,
  parseAreaEntryCosts,
  normalizeMapObjectBoundaryPlacement,
  normalizeMapStyle,
  createPaintStroke,
  normalizePaintStrokeSettings,
  type AreaType,
  type ImageImportRecipe,
  type MapAnnotation,
  type MapArea,
  type MapDocument,
  type MapLabel,
  type MapObjectGroup,
  type LineworkStroke,
  type MapVectorAreaShape,
  type MapVectorBoundary,
  type PaintStroke,
  type Point
} from "@wc2/domain";
import { t } from "@wc2/i18n";
import { assertImageLayerBounds, assertImageTextureTerrain, parseAreaCombatBonus } from "@wc2/domain";
import { normalizeProjectImageMimeType } from "./assets";
import { PROJECT_ARCHIVE_LIMITS, safeArchivePath } from "./limits";
import { parseArchivedNativeVisualSource } from "./native-visuals";
import type {
  ArchivedAnnotationAsset,
  ArchivedAsset,
  ArchivedMap,
  ArchivedProject,
  ArchivedTextureLibraryEntry,
  ArchivedVisualLayer
} from "./types";

import { parseMapRoundtrip, parseSourceAreaIds, parseEconomyEdited, parseResourceYields, parseResourceEdits } from "@wc2/domain";
import { parseArchivedLegacyPackage } from "./legacy-package";

type UnknownRecord = Record<string, unknown>;

function extensions(value: UnknownRecord, fields: readonly string[]): UnknownRecord {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
}

function parseUnmappedAreaIds(value: unknown): number[] {
  if (!Array.isArray(value) || value.some(id => !Number.isInteger(id) || id < 0 || id > 32766)
    || new Set(value).size !== value.length) throw new Error('未映射地块编号列表无效');
  return [...value];
}

function record(value: unknown, label: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("error.schemaInvalidFormat", { label }));
  return value as UnknownRecord;
}

const archiveFields = {
  project: "formatVersion id name activeMapId maps createdAt updatedAt".split(" "),
  map: "uid mapId name width height gridSize wrapX areas adjacency blockedEdges oneWayEdges labels labelGroups annotations annotationGroups annotationAssets visualLayers layers style areaIdsFile nativeVisuals background sourceMask sourceColorGrid imageImport areaTexture oceanTexture textureLibrary semanticGroups landmarks symbols roundtrip unmappedAreaIds sourceXml legacyPackage".split(" "),
  area: "id name color usesGlobalColor terrain visualTerrain movementCost entryCosts unitCapacity attackBonus defenseBonus type tax industry bounds anchors tags effects sourceAreaIds sourceXmlIds economyEdited resourceYields resourceEdits".split(" "),
  point: ["x", "y"],
  bounds: ["x", "y", "width", "height"],
  anchors: ["army", "construction", "installation"],
  effects: Object.keys(normalizeAreaEffects(undefined)),
  style: [...Object.keys(normalizeMapStyle({})), "textureOpacity", "textureScale", "landTextureFollowsColor", "oceanTextureFollowsColor"],
  layers: "background terrain borders annotations labels buildings".split(" "),
  mapLabel: "id text groupId boundaryPlacement position fontFamily fontSize color strokeColor strokeWidth align rotation scaleX scaleY skewX skewY bend opacity visible".split(" "),
  annotation: "id assetId name groupId boundaryPlacement position size rotation scaleX scaleY skewX skewY bend opacity visible".split(" "),
  group: ["id", "name"],
  asset: ["name", "mimeType", "file", "textureSampling", "bounds"],
  annotationAsset: "id name mimeType file width height".split(" "),
  texture: "id name mimeType file kind enabled textureSampling bounds".split(" "),
  recipe: "mode terrainColorMode clusterCount minComponentCells colorTolerance transparentThreshold targetAreaCount landAreaCountRatio landRatio areaLimitMergePriority subdivideAreas reuseExistingAreas strictSourceRegions strictSubdivision strictMinRegionPixels".split(" "),
  layer: "id kind name visible opacity".split(" "),
  boundary: "id areaA areaB points bounds closed".split(" "),
  shape: ["areaId", "loops"],
  line: "id points bounds closed".split(" "),
  paint: ["id", "points", "bounds", ...Object.keys(normalizePaintStrokeSettings({}))]
};

function unsupportedProjectField(path: string): never {
  throw new Error(t("error.projectUnsupportedField", { path }));
}

function knownFields(value: unknown, keys: readonly string[], path: string, unsupported = unsupportedProjectField): UnknownRecord | undefined {
  
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const object = value as UnknownRecord;
  for (const key of Object.keys(object)) {
    if (!keys.includes(key)) unsupported(`${path}.${key}`);
  }
  return object;
}

function archiveItems(value: unknown, path: string, visit: (value: unknown, path: string) => void): void {
  if (Array.isArray(value)) value.forEach((item, index) => visit(item, `${path}[${index}]`));
}

function knownPoint(value: unknown, path: string, unsupported = unsupportedProjectField): void {
  knownFields(value, archiveFields.point, path, unsupported);
}

export function assertKnownMapObjects(value: unknown, kind: "labels" | "annotations", path: string, unsupported = unsupportedProjectField): void {
  const fields = kind === "labels" ? archiveFields.mapLabel : archiveFields.annotation;
  archiveItems(value, path, (value, p) => {
    const object = knownFields(value, fields, p, unsupported);
    if (object) knownPoint(object.position, `${p}.position`, unsupported);
  });
}

function text(value: unknown, fallback: string, maxLength: number = PROJECT_ARCHIVE_LIMITS.maxNameLength): string {
  return (typeof value === "string" ? value : fallback).slice(0, maxLength);
}

function integer(value: unknown, label: string): number {
  if (!Number.isInteger(value)) throw new Error(t("error.schemaInteger", { label }));
  return value as number;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bounded(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, finite(value, fallback)));
}

function objectScale(value: unknown): number {
  return Math.max(MIN_MAP_OBJECT_SCALE, finite(value, 1));
}

function point(value: unknown, fallback: Point): Point {
  const item = value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : {};
  return { ...extensions(item, archiveFields.point), x: finite(item.x, fallback.x), y: finite(item.y, fallback.y) };
}

function asset(value: unknown): ArchivedAsset | undefined {
  if (value === undefined || value === null) return undefined;
  const item = record(value, t("schema.assetReference"));
  const mimeType = normalizeProjectImageMimeType(text(item.mimeType, ""));
  if (item.bounds !== undefined) assertImageLayerBounds(item.bounds);
  if (item.textureSampling !== undefined && item.textureSampling !== "stretch" && item.textureSampling !== "source" && item.textureSampling !== "features") {
    throw new Error(t("error.textureSampling"));
  }
  return {
    ...extensions(item, [...archiveFields.asset, ...archiveFields.annotationAsset, ...archiveFields.texture]),
    name: text(item.name, "asset"),
    mimeType,
    file: safeArchivePath(text(item.file, "", 500)),
    ...(item.bounds === undefined ? {} : { bounds: { ...item.bounds } }),
    ...(item.textureSampling ? { textureSampling: item.textureSampling } : {})
  };
}


function textureLibraryEntries(value: unknown): ArchivedTextureLibraryEntry[] {
  if (!Array.isArray(value)) return [];
  const result: ArchivedTextureLibraryEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const data = asset(record);
    if (!data) continue;
    const id = typeof record.id === "string" && record.id.trim() ? record.id.trim() : `texture-${result.length + 1}`;
    const kind = record.kind === "sea" ? "sea" : "land";
    result.push({
      ...data,
      id,
      kind,
      enabled: record.enabled !== false
    });
  }
  return result;
}

function areaType(value: unknown): AreaType {
  return value === "capital" || value === "port" || value === "large city" || value === "normal city" ? value : "normal";
}

function areas(value: unknown): Record<number, MapArea> {
  const source = record(value, t("schema.areaProperties"));
  const result: Record<number, MapArea> = {};
  for (const [key, raw] of Object.entries(source)) {
    const id = Number.parseInt(key, 10);
    if (!Number.isInteger(id) || id < 0 || id > MAX_NATIVE_AREA_ID) throw new Error(t("error.schemaAreaId", { id: key }));
    const item = record(raw, t("common.area", { id }));
    if (item.multipartTerritory !== undefined && typeof item.multipartTerritory !== 'boolean') {
      throw new Error(t("schema.areaProperties"));
    }
    if (item.movementCost !== undefined && (!Number.isInteger(item.movementCost) || Number(item.movementCost) < 1 || Number(item.movementCost) > 99)) {
      throw new Error(t("area.invalidMovementCost"));
    }
    if (item.unitCapacity !== undefined && (!Number.isInteger(item.unitCapacity) || Number(item.unitCapacity) < 1 || Number(item.unitCapacity) > 4)) {
      throw new Error(t("area.invalidUnitCapacity"));
    }
    const defaults = createArea(id, { x: 0, y: 0 });
    const boundsNode = item.bounds && typeof item.bounds === "object" ? item.bounds as UnknownRecord : {};
    const bounds = {
      ...extensions(boundsNode, archiveFields.bounds),
      x: finite(boundsNode.x, defaults.bounds.x),
      y: finite(boundsNode.y, defaults.bounds.y),
      width: finite(boundsNode.width, defaults.bounds.width),
      height: finite(boundsNode.height, defaults.bounds.height)
    };
    const anchors = item.anchors && typeof item.anchors === "object" ? item.anchors as UnknownRecord : {};
    result[id] = {
      ...defaults,
      ...extensions(item, archiveFields.area),
      id,
      ...(item.sourceAreaIds === undefined ? {} : { sourceAreaIds: parseSourceAreaIds(item.sourceAreaIds)! }),
      ...(item.sourceXmlIds === undefined ? {} : { sourceXmlIds: parseSourceAreaIds(item.sourceXmlIds)! }),
      ...(item.economyEdited === undefined ? {} : { economyEdited: parseEconomyEdited(item.economyEdited)! }),
      ...(item.resourceYields === undefined ? {} : { resourceYields: parseResourceYields(item.resourceYields)! }),
      ...(item.resourceEdits === undefined ? {} : { resourceEdits: parseResourceEdits(item.resourceEdits)! }),
      name: text(item.name, t("common.area", { id })),
      color: text(item.color, defaults.color, 32),
      usesGlobalColor: typeof item.usesGlobalColor === "boolean"
        ? item.usesGlobalColor
        : isDefaultGeneratedAreaColor(text(item.color, defaults.color, 32)),
      terrain: item.terrain === "sea" ? "sea" : "land",
      ...(item.visualTerrain === "sea" || item.visualTerrain === "land" ? { visualTerrain: item.visualTerrain } : {}),
      movementCost: item.movementCost === undefined ? 1 : Number(item.movementCost),
      entryCosts: parseAreaEntryCosts(item.entryCosts, id),
      unitCapacity: item.unitCapacity === undefined ? 4 : Number(item.unitCapacity),
      attackBonus: parseAreaCombatBonus(item.attackBonus),
      defenseBonus: parseAreaCombatBonus(item.defenseBonus),
      type: areaType(item.type),
      tax: Math.max(MIN_AREA_TAX, Math.min(MAX_AREA_TAX, Math.trunc(finite(item.tax, 0)))),
      industry: Math.max(0, Math.min(9999, Math.trunc(finite(item.industry, 0)))),
      bounds,
      anchors: {
        ...extensions(anchors, archiveFields.anchors),
        army: point(anchors.army, defaults.anchors.army),
        construction: point(anchors.construction, defaults.anchors.construction),
        installation: point(anchors.installation, defaults.anchors.installation)
      },
      tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 32) : [],
      effects: { ...extensions(item.effects && typeof item.effects === 'object' && !Array.isArray(item.effects)
        ? item.effects as UnknownRecord : {}, archiveFields.effects), ...normalizeAreaEffects(item.effects) }
    };
  }
  return result;
}

function adjacency(value: unknown): Record<number, number[]> {
  const source = record(value, t("schema.adjacencyData"));
  const result: Record<number, number[]> = {};
  for (const [key, raw] of Object.entries(source)) {
    const id = Number.parseInt(key, 10);
    if (!Number.isInteger(id) || !Array.isArray(raw)) throw new Error(t("error.schemaAdjacency", { id: key }));
    result[id] = [...new Set(raw.filter((item): item is number => Number.isInteger(item)))];
  }
  return result;
}

function labels(value: unknown): MapLabel[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw, index) => {
    const item = record(raw, t("schema.label", { index: index + 1 }));
    return {
      ...extensions(item, archiveFields.mapLabel),
      id: text(item.id, `label-${index}`, 100),
      text: text(item.text, "", PROJECT_ARCHIVE_LIMITS.maxLabelLength),
      groupId: typeof item.groupId === "string" ? text(item.groupId, "", 100) || null : null,
      boundaryPlacement: normalizeMapObjectBoundaryPlacement(item.boundaryPlacement),
      position: point(item.position, { x: 0, y: 0 }),
      fontFamily: text(item.fontFamily, "Georgia, 'Times New Roman', 'Noto Serif SC', serif", 200),
      fontSize: Math.max(8, Math.min(160, finite(item.fontSize, 28))),
      color: text(item.color, "#f4edda", 32),
      strokeColor: text(item.strokeColor, "#34342d", 32),
      strokeWidth: Math.max(0, Math.min(20, finite(item.strokeWidth, 3))),
      align: item.align === "left" || item.align === "right" ? item.align : "center",
      rotation: Math.max(-180, Math.min(180, finite(item.rotation, 0))),
      scaleX: objectScale(item.scaleX),
      scaleY: objectScale(item.scaleY),
      skewX: Math.max(-60, Math.min(60, finite(item.skewX, 0))),
      skewY: Math.max(-60, Math.min(60, finite(item.skewY, 0))),
      bend: Math.max(-1, Math.min(1, finite(item.bend, 0))),
      opacity: Math.max(0, Math.min(1, finite(item.opacity, 1))),
      visible: item.visible !== false
    };
  });
}

function annotations(value: unknown): MapAnnotation[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw, index) => {
    const item = record(raw, t("schema.annotation", { index: index + 1 }));
    return {
      ...extensions(item, archiveFields.annotation),
      id: text(item.id, `annotation-${index}`, 100),
      assetId: text(item.assetId, "", 100),
      name: text(item.name, t("annotation.defaultNumber", { index: index + 1 })),
      groupId: typeof item.groupId === "string" ? text(item.groupId, "", 100) || null : null,
      boundaryPlacement: normalizeMapObjectBoundaryPlacement(item.boundaryPlacement),
      position: point(item.position, { x: 0, y: 0 }),
      size: Math.max(8, Math.min(256, finite(item.size, 32))),
      rotation: Math.max(-180, Math.min(180, finite(item.rotation, 0))),
      scaleX: objectScale(item.scaleX),
      scaleY: objectScale(item.scaleY),
      skewX: Math.max(-60, Math.min(60, finite(item.skewX, 0))),
      skewY: Math.max(-60, Math.min(60, finite(item.skewY, 0))),
      bend: Math.max(-1, Math.min(1, finite(item.bend, 0))),
      opacity: Math.max(0, Math.min(1, finite(item.opacity, 1))),
      visible: item.visible !== false
    };
  });
}

function objectGroups(value: unknown): MapObjectGroup[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const groups: MapObjectGroup[] = [];
  for (const raw of value.slice(0, PROJECT_ARCHIVE_LIMITS.maxObjectGroups)) {
    const item = record(raw, t("schema.objectGroup"));
    const id = text(item.id, "", 100);
    if (!id || ids.has(id)) continue;
    ids.add(id);
    groups.push({ ...extensions(item, archiveFields.group), id, name: text(item.name, t("group.untitled")) });
  }
  return groups;
}

function annotationAssets(value: unknown): ArchivedAnnotationAsset[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw, index) => {
    const item = record(raw, t("schema.annotationAsset", { index: index + 1 }));
    const reference = asset(item);
    if (!reference) throw new Error(t("error.schemaInvalidFormat", { label: t("schema.annotationAsset", { index: index + 1 }) }));
    return {
      ...reference,
      id: text(item.id, `annotation-asset-${index}`, 100),
      width: Math.max(1, Math.min(4096, Math.round(finite(item.width, 32)))),
      height: Math.max(1, Math.min(4096, Math.round(finite(item.height, 32))))
    };
  });
}

function lineworkStroke(value: unknown, index: number): LineworkStroke {
  const item = record(value, t("schema.lineworkStroke", { index: index + 1 }));
  const points = vectorPoints(item.points, 2);
  const bounds = vectorBounds(points);
  return {
    ...extensions(item, archiveFields.line),
    id: text(item.id, `stroke-${index}`, 100),
    points,
    bounds,
    closed: item.closed === true
  };
}

function vectorPoints(value: unknown, minimum: number): Point[] {
  const points = Array.isArray(value)
    ? value.map((raw) => point(raw, { x: 0, y: 0 }))
    : [];
  return points.length >= minimum ? points : [];
}

function paintStroke(value: unknown, index: number): PaintStroke | null {
  const item = record(value, t("schema.paintStroke", { index: index + 1 }));
  const points = Array.isArray(item.points)
    ? item.points.slice(0, 20_000).map((candidate) => point(candidate, { x: 0, y: 0 }))
    : [];
  const stroke = createPaintStroke(
    text(item.id, `paint-stroke-${index}`, 100),
    points,
    normalizePaintStrokeSettings({
      mode: item.mode as PaintStroke["mode"],
      boundaryPlacement: item.boundaryPlacement as PaintStroke["boundaryPlacement"],
      size: finite(item.size, 32),
      color: text(item.color, "#6d978d", 32),
      opacity: finite(item.opacity, 1),
      hardness: finite(item.hardness, 0.8),
      spacing: finite(item.spacing, 0.15),
      density: finite(item.density, 0.65),
      scatter: finite(item.scatter, 0),
      falloff: item.falloff as PaintStroke["falloff"],
      flow: finite(item.flow, 0.2),
      intensity: finite(item.intensity, 0.5),
      iconAssetId: typeof item.iconAssetId === "string" ? item.iconAssetId : null,
      iconRotation: finite(item.iconRotation, 0),
      iconRotationMode: item.iconRotationMode as PaintStroke["iconRotationMode"],
      iconSizeJitter: finite(item.iconSizeJitter, 0),
      iconAngleJitter: finite(item.iconAngleJitter, 0),
      iconTintMode: item.iconTintMode as PaintStroke["iconTintMode"],
      seed: Number.isInteger(item.seed) ? item.seed as number : index + 1
    })
  );
  return stroke ? { ...extensions(item, archiveFields.paint), ...stroke } : null;
}

function vectorBounds(points: readonly Point[]): MapVectorBoundary["bounds"] {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = points[0]!.x;
  let minY = points[0]!.y;
  let maxX = minX;
  let maxY = minY;
  for (let index = 1; index < points.length; index += 1) {
    const entry = points[index]!;
    minX = Math.min(minX, entry.x);
    minY = Math.min(minY, entry.y);
    maxX = Math.max(maxX, entry.x);
    maxY = Math.max(maxY, entry.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function vectorBoundary(value: unknown, index: number): MapVectorBoundary {
  const item = record(value, `vectorBoundary-${index}`);
  const points = vectorPoints(item.points, 2);
  return {
    ...extensions(item, archiveFields.boundary),
    id: text(item.id, `boundary-${index}`, 100),
    areaA: Math.max(-1, Math.min(MAX_NATIVE_AREA_ID, integer(item.areaA, `vectorBoundary-${index}.areaA`))),
    areaB: Math.max(-1, Math.min(MAX_NATIVE_AREA_ID, integer(item.areaB, `vectorBoundary-${index}.areaB`))),
    points,
    bounds: vectorBounds(points),
    closed: item.closed === true
  };
}

function vectorAreaShape(value: unknown, index: number): MapVectorAreaShape {
  const item = record(value, `vectorAreaShape-${index}`);
  const loops = Array.isArray(item.loops)
    ? item.loops.map((loop) => vectorPoints(loop, 3)).filter((loop) => loop.length >= 3)
    : [];
  return {
    ...extensions(item, archiveFields.shape),
    areaId: Math.max(0, Math.min(MAX_NATIVE_AREA_ID, integer(item.areaId, `vectorAreaShape-${index}.areaId`))),
    loops
  };
}

export function parseMapContentLayer(value: unknown): import('@wc2/domain').MapContentVisualLayer {
  const item = record(value, 'mapContentLayer');
  if (item.kind !== 'map') throw new Error('地图兼容转换的图层类型不一致。');
  const layer = visualLayers([item], 'compatibility')[0];
  if (layer?.kind !== 'map') throw new Error('地图兼容转换的图层缺失。');
  
  
  if ((layer.sourceCoastVersion ?? 0) >= 8) return layer;
  return { ...layer,
    vectorBoundaries: coalesceMapVectorBoundaries(layer.vectorBoundaries),
    vectorAreaShapes: normalizeMapVectorAreaShapes(layer.vectorAreaShapes) };
}

function visualLayers(value: unknown, mapUid: string, background?: ArchivedAsset): ArchivedVisualLayer[] {
  const source = Array.isArray(value) ? value.slice(0, 128) : [];
  const result: ArchivedVisualLayer[] = [];
  let hasMapLayer = false;
  for (let index = 0; index < source.length; index += 1) {
    const item = record(source[index], t("schema.visualLayer", { index: index + 1 }));
    if (!['map', 'image', 'linework', 'paint'].includes(String(item.kind))) {
      throw new Error(t('error.projectUnsupportedField', { path: `visualLayers[${index}].kind` }));
    }
    const common = {
      ...extensions(item, [...archiveFields.layer, 'vectorBoundaries', 'vectorAreaShapes', 'sourceCoastVersion',
        'asset', 'texture', 'textureTerrain', 'bounds', 'strokes']),
      id: text(item.id, `layer-${index}`, 100),
      name: text(item.name, t("layer.untitled")),
      visible: item.visible !== false,
      opacity: bounded(item.opacity, 1, 0, 1)
    };
    if (item.kind === "map") {
      if (hasMapLayer) continue;
      hasMapLayer = true;
      const sourceCoastVersion = item.sourceCoastVersion === undefined ? undefined
        : integer(item.sourceCoastVersion, 'sourceCoastVersion');
      if (sourceCoastVersion !== undefined && sourceCoastVersion < 1) throw new Error('无效的海岸兼容转换版本');
      const vectorBoundaries = Array.isArray(item.vectorBoundaries)
        ? item.vectorBoundaries.map(vectorBoundary).filter((boundary) => boundary.points.length >= 2)
        : [];
      const vectorAreaShapes = Array.isArray(item.vectorAreaShapes)
        ? item.vectorAreaShapes.map(vectorAreaShape).filter((shape) => (sourceCoastVersion ?? 0) >= 8 || shape.loops.length > 0)
        : [];
      result.push({ ...common, kind: "map", vectorBoundaries, vectorAreaShapes,
        ...(sourceCoastVersion === undefined ? {} : { sourceCoastVersion }) });
      continue;
    }
    if (item.kind === "image") {
      const layerAsset = asset(item.asset);
      if (item.texture !== undefined && typeof item.texture !== "boolean") throw new Error("图片纹理标记无效。");
      if (item.textureTerrain !== undefined) assertImageTextureTerrain(item.textureTerrain);
      if (item.bounds !== undefined) assertImageLayerBounds(item.bounds);
      if (layerAsset) result.push({ ...common, kind: "image", asset: layerAsset,
        ...(item.texture === undefined ? {} : { texture: item.texture as boolean }),
        ...(item.textureTerrain === undefined ? {} : { textureTerrain: item.textureTerrain }),
        ...(item.bounds === undefined ? {} : { bounds: { ...item.bounds } }) });
      continue;
    }
    if (item.kind === "linework") {
      const strokes = Array.isArray(item.strokes)
        ? item.strokes.slice(0, 5000).map(lineworkStroke).filter((stroke) => stroke.points.length >= 2)
        : [];
      result.push({ ...common, kind: "linework", strokes });
      continue;
    }
    if (item.kind === "paint") {
      const strokes = Array.isArray(item.strokes)
        ? item.strokes.slice(0, 5000).map(paintStroke).filter((stroke): stroke is PaintStroke => stroke !== null)
        : [];
      result.push({ ...common, kind: "paint", strokes });
    }
  }
  if (!hasMapLayer) {
    result.push({
      id: `${mapUid}-content`,
      kind: "map",
      name: t("layer.mapContent"),
      visible: true,
      opacity: 1,
      vectorBoundaries: [],
      vectorAreaShapes: []
    });
  }
  if (!result.some((layer) => layer.kind === "image") && background) {
    result.unshift({
      id: `${mapUid}-source`,
      kind: "image",
      name: background.name,
      visible: true,
      opacity: 1,
      asset: background
    });
  }
  return result;
}

function imageImportRecipe(value: unknown): ImageImportRecipe | undefined {
  if (value === undefined || value === null) return undefined;
  const item = record(value, t("schema.imageImportRecipe"));
  const terrainColorMode = item.terrainColorMode ?? "auto";
  if (item.strictSourceRegions !== undefined && typeof item.strictSourceRegions !== "boolean") {
    throw new Error(t("error.imageStrictRecipe"));
  }
  if (item.strictSubdivision !== undefined && typeof item.strictSubdivision !== "boolean") {
    throw new Error(t("error.imageStrictRecipe"));
  }
  if (item.strictMinRegionPixels !== undefined && (!Number.isInteger(item.strictMinRegionPixels)
    || (item.strictMinRegionPixels as number) < 0 || (item.strictMinRegionPixels as number) > MAX_IMAGE_MINIMUM_PIXELS)) {
    throw new Error(t("error.imageStrictMinimum"));
  }
  if (terrainColorMode !== "auto" && terrainColorMode !== "dark-land" && terrainColorMode !== "light-land") {
    throw new Error(t("error.imageTerrainColorMode"));
  }
  const targetAreaCount = Number.isInteger(item.targetAreaCount)
    ? Math.max(1, Math.min(MAX_NATIVE_AREA_COUNT, item.targetAreaCount as number))
    : undefined;
  const rawLandAreaCountRatio = item.landAreaCountRatio ?? item.landRatio;
  const landAreaCountRatio = rawLandAreaCountRatio === undefined
    ? undefined
    : bounded(rawLandAreaCountRatio, 50, 1, 99);
  const areaLimitMergePriority = item.areaLimitMergePriority === "land" || item.areaLimitMergePriority === "sea"
    ? item.areaLimitMergePriority
    : undefined;
  return {
    ...extensions(item, archiveFields.recipe),
    mode: item.mode === "mask" ? "mask" : "smart",
    terrainColorMode,
    clusterCount: Math.max(2, Math.min(64, Math.round(finite(item.clusterCount, 24)))),
    minComponentCells: Math.max(1, Math.min(MAX_IMAGE_MINIMUM_CELLS, Math.round(finite(item.minComponentCells, 2)))),
    colorTolerance: Math.max(0, Math.min(MAX_IMAGE_COLOR_TOLERANCE, finite(item.colorTolerance, 18))),
    transparentThreshold: Math.max(0, Math.min(255, Math.round(finite(item.transparentThreshold, 24)))),
    ...(targetAreaCount === undefined ? {} : { targetAreaCount }),
    ...(landAreaCountRatio === undefined ? {} : { landAreaCountRatio }),
    ...(areaLimitMergePriority === undefined ? {} : { areaLimitMergePriority }),
    subdivideAreas: item.subdivideAreas !== false,
    reuseExistingAreas: item.reuseExistingAreas !== false,
    ...(item.strictSourceRegions === undefined ? {} : { strictSourceRegions: item.strictSourceRegions as boolean }),
    ...(item.strictSubdivision === undefined ? {} : { strictSubdivision: item.strictSubdivision as boolean }),
    ...(item.strictMinRegionPixels === undefined ? {} : { strictMinRegionPixels: item.strictMinRegionPixels as number })
  };
}

function sourceXml(value: unknown): MapDocument["sourceXml"] {
  if (value === undefined) return undefined;
  const source = record(value, "sourceXml");
  if (Object.keys(source).some(key => !["economy", "mapList"].includes(key))) throw new Error("原生 XML 来源字段无效");
  for (const text of Object.values(source)) {
    if (typeof text !== "string" || text.length > 16 * 1024 * 1024) throw new Error("原生 XML 来源损坏或超过容量限制");
  }
  return { ...source } as NonNullable<MapDocument["sourceXml"]>;
}

function archivedMap(value: unknown): ArchivedMap {
  const item = record(value, t("schema.map"));
  const mapId = integer(item.mapId, t("schema.mapId"));
  if (mapId < 1 || mapId > MAX_MAP_ID) {
    throw new Error(t("validation.invalid-map-id", { id: mapId }));
  }
  const width = integer(item.width, t("schema.mapWidth"));
  const height = integer(item.height, t("schema.mapHeight"));
  assertMapDimensions(width, height);
  if (item.gridSize !== undefined && integer(item.gridSize, t("schema.gridSize")) !== NATIVE_GRID_SIZE) throw new Error(t("error.schemaNativeGrid"));
  const defaultName = t("common.mapPrefix", { id: mapId });
  const style = item.style && typeof item.style === "object" ? item.style as UnknownRecord : {};
  const layers = item.layers && typeof item.layers === "object" ? item.layers as UnknownRecord : {};
  const background = asset(item.background);
  const sourceMask = asset(item.sourceMask);
  const sourceColorGrid = asset(item.sourceColorGrid);
  const areaTexture = asset(item.areaTexture);
  const oceanTexture = asset(item.oceanTexture);
  const textureLibrary = textureLibraryEntries(item.textureLibrary);
  const parsedAnnotationAssets = annotationAssets(item.annotationAssets);
  const parsedLabelGroups = objectGroups(item.labelGroups);
  const parsedAnnotationGroups = objectGroups(item.annotationGroups);
  const labelGroupIds = new Set(parsedLabelGroups.map((group) => group.id));
  const annotationGroupIds = new Set(parsedAnnotationGroups.map((group) => group.id));
  const parsedLabels = labels(item.labels).map((label) => ({
    ...label,
    groupId: label.groupId && labelGroupIds.has(label.groupId) ? label.groupId : null
  }));
  const parsedAnnotations = annotations(item.annotations).map((annotation) => ({
    ...annotation,
    groupId: annotation.groupId && annotationGroupIds.has(annotation.groupId) ? annotation.groupId : null
  }));
  const recipe = imageImportRecipe(item.imageImport);
  const mapUid = text(item.uid, createUid('map'), 100);
  const parsedVisualLayers = visualLayers(item.visualLayers, mapUid, background);
  const parsedAdjacency = adjacency(item.adjacency);
  return {
    ...extensions(item, archiveFields.map),
    ...Object.fromEntries(['semanticGroups', 'landmarks', 'symbols'].filter(key => item[key] !== undefined).map(key => [key, item[key]])),
    uid: mapUid,
    ...(item.legacyPackage === undefined ? {} : { legacyPackage: parseArchivedLegacyPackage(item.legacyPackage)! }),
    ...(item.sourceXml === undefined ? {} : { sourceXml: sourceXml(item.sourceXml)! }),
    mapId,
    ...(item.roundtrip === undefined ? {} : { roundtrip: parseMapRoundtrip(item.roundtrip)! }),
    ...(item.unmappedAreaIds === undefined ? {} : { unmappedAreaIds: parseUnmappedAreaIds(item.unmappedAreaIds) }),
    name: text(item.name, defaultName),
    width,
    height,
    gridSize: NATIVE_GRID_SIZE,
    wrapX: item.wrapX !== false,
    areas: areas(item.areas),
    adjacency: parsedAdjacency,
    oneWayEdges: parseOneWayEdges(item.oneWayEdges, parsedAdjacency),
    blockedEdges: Array.isArray(item.blockedEdges) ? item.blockedEdges.filter((entry): entry is string => typeof entry === "string").slice(0, 200000) : [],
    labels: parsedLabels,
    labelGroups: parsedLabelGroups,
    annotations: parsedAnnotations,
    annotationGroups: parsedAnnotationGroups,
    annotationAssets: parsedAnnotationAssets,
    visualLayers: parsedVisualLayers,
    layers: {
      ...extensions(layers, archiveFields.layers),
      background: layers.background !== false,
      terrain: layers.terrain !== false,
      borders: layers.borders !== false,
      annotations: layers.annotations === undefined ? layers.buildings !== false : layers.annotations !== false,
      labels: layers.labels !== false
    },
    style: { ...extensions(style, archiveFields.style), ...normalizeMapStyle(style) },
    areaIdsFile: safeArchivePath(text(item.areaIdsFile, "", 500)),
    ...(item.nativeVisuals === undefined ? {} : { nativeVisuals: parseArchivedNativeVisualSource(item.nativeVisuals) }),
    ...(background ? { background } : {}),
    ...(sourceMask ? { sourceMask } : {}),
    ...(sourceColorGrid ? { sourceColorGrid } : {}),
    ...(recipe ? { imageImport: recipe } : {}),
    ...(areaTexture ? { areaTexture } : {}),
    ...(oceanTexture ? { oceanTexture } : {}),
    ...(textureLibrary.length ? { textureLibrary } : {})
  };
}

export function parseArchivedProject(value: unknown): ArchivedProject {
  const item = record(value, "project.json");
  if ('retainedArchiveFiles' in item) unsupportedProjectField('project.json.retainedArchiveFiles');
  const version = integer(item.formatVersion, t("schema.projectVersion"));
  if (version < 1 || version > PROJECT_FORMAT_VERSION) throw new Error(t("error.schemaVersion", { version }));
  if (!Array.isArray(item.maps) || item.maps.length === 0) throw new Error(t("validation.empty-project"));
  if (item.maps.length > MAX_PROJECT_MAPS) throw new Error(t("validation.map-capacity"));
  
  
  const maps = item.maps.map(archivedMap);
  const activeMapId = Number.isInteger(item.activeMapId) ? item.activeMapId as number : maps[0]!.mapId;
  return {
    ...extensions(item, archiveFields.project),
    formatVersion: version,
    id: text(item.id, "imported-project", 100),
    name: text(item.name, t("common.importedProject")),
    activeMapId,
    maps,
    createdAt: text(item.createdAt, new Date().toISOString(), 64),
    updatedAt: text(item.updatedAt, new Date().toISOString(), 64)
  };
}
