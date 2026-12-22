import {
  MIN_MAP_OBJECT_SCALE,
  MIN_AREA_TAX,
  MAX_AREA_TAX,
  MAX_AREA_NAME_LENGTH,
  MAX_AREA_TAG_LENGTH,
  MAX_AREA_TAGS,
  MAX_MAP_ID,
  MAX_MAP_LABEL_FONT_LENGTH,
  MAX_MAP_LABEL_LENGTH,
  MAX_MAP_OBJECT_ID_LENGTH,
  MAX_MAP_OBJECT_NAME_LENGTH,
  MAX_NATIVE_AREA_ID,
  MAX_MAP_HEIGHT,
  MAX_MAP_NAME_LENGTH,
  MAX_MAP_OBJECT_GROUPS,
  MAX_MAP_WIDTH,
  edgeKey,
  gridDimensions,
  normalizeAreaEffects,
  type MapDocument,
  type MapProject
} from "@wc2/domain";
import type { MessageKey, MessageParams } from "@wc2/i18n";

export type ValidationLevel = "error" | "warning" | "info";

export interface ValidationIssue {
  level: ValidationLevel;
  code: string;
  messageKey: MessageKey;
  params?: MessageParams;
  mapId?: number;
  areaId?: number;
}

export function validateMap(map: MapDocument): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (issue: Omit<ValidationIssue, "mapId">): void => {
    issues.push({ ...issue, mapId: map.mapId });
  };
  if (!map.name.trim() || unicodeLength(map.name) > MAX_MAP_NAME_LENGTH) {
    add({ level: "error", code: "map-name", messageKey: "validation.map-name", params: { count: MAX_MAP_NAME_LENGTH } });
  }
  if (map.width <= 0 || map.height <= 0 || map.width > MAX_MAP_WIDTH || map.height > MAX_MAP_HEIGHT) {
    add({ level: "error", code: "dimension-range", messageKey: "validation.dimension-range", params: { width: MAX_MAP_WIDTH, height: MAX_MAP_HEIGHT } });
  }
  if (map.width % map.gridSize !== 0 || map.height % map.gridSize !== 0) {
    add({ level: "error", code: "dimension-grid", messageKey: "validation.dimension-grid", params: { size: map.gridSize } });
  }
  const grid = gridDimensions(map);
  if (map.areaIds.length !== grid.width * grid.height) {
    add({ level: "error", code: "mark-size", messageKey: "validation.mark-size" });
  }
  const ids = Object.keys(map.areas).map(Number).sort((a, b) => a - b);
  if (ids.length > MAX_NATIVE_AREA_ID + 1) {
    add({ level: "error", code: "area-capacity", messageKey: "validation.area-capacity", params: { count: MAX_NATIVE_AREA_ID + 1 } });
  }
  for (let index = 0; index < ids.length; index += 1) {
    if (ids[index] !== index) {
      add({ level: "error", code: "area-id-gap", messageKey: "validation.area-id-gap" });
      break;
    }
  }
  const areaExists = new Uint8Array(MAX_NATIVE_AREA_ID + 1);
  for (const id of ids) {
    if (id >= 0 && id <= MAX_NATIVE_AREA_ID) areaExists[id] = 1;
  }
  const usedIds = new Uint8Array(MAX_NATIVE_AREA_ID + 1);
  const legacyUnmapped = new Set(map.unmappedAreaIds ?? []);
  if (legacyUnmapped.size !== (map.unmappedAreaIds?.length ?? 0)
    || [...legacyUnmapped].some(id => !Number.isInteger(id) || id < 0 || id > MAX_NATIVE_AREA_ID || !map.areas[id])) {
    add({ level: "error", code: "invalid-unmapped-id", messageKey: "validation.invalid-mark-id", params: { id: -1 } });
  }
  for (let index = 0; index < map.areaIds.length; index += 1) {
    const id = map.areaIds[index]!;
    if (id < -1 || id > MAX_NATIVE_AREA_ID || (id >= 0 && areaExists[id] === 0)) {
      add({ level: "error", code: "invalid-mark-id", messageKey: "validation.invalid-mark-id", params: { id }, ...(id >= 0 ? { areaId: id } : {}) });
      break;
    }
    if (id >= 0) usedIds[id] = 1;
  }
  for (const id of ids) {
    const area = map.areas[id]!;
    const movementCost = area.movementCost ?? 1;
    for (const [from, cost] of Object.entries(area.entryCosts ?? {})) {
      if (!/^\d+$/.test(from) || !map.areas[Number(from)] || Number(from) === id || !Number.isInteger(cost) || cost < 1 || cost > 99) {
        add({ level: "error", code: "entry-cost", messageKey: "area.invalidMovementCost", areaId: id });
      }
    }
    const unitCapacity = area.unitCapacity ?? 4;
    if ([area.attackBonus, area.defenseBonus].some(value => value !== undefined
      && (!Number.isInteger(value) || value < -99 || value > 99))) {
      add({ level: "error", code: "combat-bonus", messageKey: "area.invalidCombatBonus", areaId: id });
    }
    if (!Number.isInteger(movementCost) || movementCost < 1 || movementCost > 99) {
      add({ level: "error", code: "movement-cost", messageKey: "area.invalidMovementCost", areaId: id });
    }
    if (!Number.isInteger(unitCapacity) || unitCapacity < 1 || unitCapacity > 4) {
      add({ level: "error", code: "unit-capacity", messageKey: "area.invalidUnitCapacity", areaId: id });
    }
    if (usedIds[id] === 0) add({ level: legacyUnmapped.has(id) ? "warning" : "error", code: "empty-area", messageKey: "validation.empty-area", params: { id }, areaId: id });
    if (!area.name.trim() || unicodeLength(area.name) > MAX_AREA_NAME_LENGTH) {
      add({ level: "error", code: "area-name", messageKey: "validation.area-name", params: { id, count: MAX_AREA_NAME_LENGTH }, areaId: id });
    }
    if (area.tags.length > MAX_AREA_TAGS || area.tags.some((tag) => unicodeLength(tag) > MAX_AREA_TAG_LENGTH)) {
      add({
        level: "error",
        code: "area-tags",
        messageKey: "validation.area-tags",
        params: { id, tagCount: MAX_AREA_TAGS, length: MAX_AREA_TAG_LENGTH },
        areaId: id
      });
    }
    if (!isCanonicalHexColor(area.color)) {
      add({ level: "error", code: "area-color", messageKey: "validation.area-color", params: { id }, areaId: id });
    }
    if (!validNativeRect(area.bounds)
      || !validNativePoint(area.anchors.army)
      || !validNativePoint(area.anchors.construction)
      || !validNativePoint(area.anchors.installation)) {
      add({ level: "error", code: "area-geometry", messageKey: "validation.area-geometry", params: { id }, areaId: id });
    }
    if (!Number.isInteger(area.tax) || area.tax < MIN_AREA_TAX || area.tax > MAX_AREA_TAX) {
      add({ level: "error", code: "tax-range", messageKey: "validation.tax-range", params: { id }, areaId: id });
    }
    if (!Number.isInteger(area.industry) || area.industry < 0 || area.industry > 9999) {
      add({ level: "error", code: "industry-range", messageKey: "validation.industry-range", params: { id }, areaId: id });
    }
    if (Object.entries(normalizeAreaEffects(area.effects)).some(([key, value]) =>
      area.effects?.[key as keyof typeof area.effects] !== value)) {
      add({ level: "error", code: "area-effects", messageKey: "validation.area-effects", params: { id }, areaId: id });
    }
  }
  const areaIdSet = new Set(ids);
  const adjacencyEntries = Object.entries(map.adjacency);
  const invalidAdjacency = adjacencyEntries.length !== ids.length || adjacencyEntries.some(([idText, neighbors]) => {
    const id = Number(idText);
    return !Number.isInteger(id)
      || idText !== String(id)
      || !areaIdSet.has(id)
      || !Array.isArray(neighbors)
      || new Set(neighbors).size !== neighbors.length
      || neighbors.some((neighbor) => !Number.isInteger(neighbor) || !areaIdSet.has(neighbor) || neighbor === id);
  });
  if (invalidAdjacency) {
    add({ level: "error", code: "invalid-adjacency", messageKey: "validation.invalid-adjacency" });
  }
  for (const [idText, neighbors] of adjacencyEntries) {
    const id = Number(idText);
    if (!Number.isInteger(id) || !Array.isArray(neighbors)) continue;
    for (const neighbor of neighbors) {
      if (Number.isInteger(neighbor) && !map.adjacency[neighbor]?.includes(id)) {
        add({ level: "error", code: "asymmetric-adjacency", messageKey: "validation.asymmetric-adjacency", params: { id, neighbor }, areaId: id });
      }
    }
  }
  const blockedEdges = new Set<string>();
  const directedPairs = new Set<string>();
  for (const edge of map.oneWayEdges ?? []) {
    const key = edgeKey(edge.from, edge.to);
    if (!Number.isInteger(edge.from) || !Number.isInteger(edge.to) || edge.from === edge.to
      || !map.adjacency[edge.from]?.includes(edge.to) || !map.adjacency[edge.to]?.includes(edge.from)
      || directedPairs.has(key)) {
      add({ level: "error", code: "invalid-adjacency", messageKey: "validation.invalid-adjacency" });
    }
    directedPairs.add(key);
  }
  for (const blocked of map.blockedEdges) {
    const [left, right] = blocked.split(":").map(Number);
    if (!Number.isInteger(left)
      || !Number.isInteger(right)
      || edgeKey(left!, right!) !== blocked
      || !map.adjacency[left!]?.includes(right!)
      || blockedEdges.has(blocked)) {
      add({ level: "error", code: "stale-blocked-edge", messageKey: "validation.stale-blocked-edge", params: { edge: blocked } });
    }
    blockedEdges.add(blocked);
  }
  if (map.labels.some((label) => label.visible && !label.text.trim())) {
    add({ level: "warning", code: "empty-label", messageKey: "validation.empty-label" });
  }
  const labelGroupIds = new Set(map.labelGroups.map((group) => group.id));
  const annotationGroupIds = new Set(map.annotationGroups.map((group) => group.id));
  if (map.labelGroups.length > MAX_MAP_OBJECT_GROUPS || map.annotationGroups.length > MAX_MAP_OBJECT_GROUPS) {
    add({ level: "error", code: "object-group-capacity", messageKey: "validation.object-group-capacity", params: { count: MAX_MAP_OBJECT_GROUPS } });
  }
  if (labelGroupIds.size !== map.labelGroups.length
    || annotationGroupIds.size !== map.annotationGroups.length
    || map.labelGroups.some((group) => !validIdentifier(group.id))
    || map.annotationGroups.some((group) => !validIdentifier(group.id))) {
    add({ level: "error", code: "object-group-id", messageKey: "validation.object-group-id" });
  }
  if (map.labels.some((label) => label.groupId != null && !labelGroupIds.has(label.groupId))) {
    add({ level: "error", code: "label-group-missing", messageKey: "validation.label-group-missing" });
  }
  if (map.annotations.some((annotation) => annotation.groupId != null && !annotationGroupIds.has(annotation.groupId))) {
    add({ level: "error", code: "annotation-group-missing", messageKey: "validation.annotation-group-missing" });
  }
  const labelIds = new Set(map.labels.map((label) => label.id));
  if (labelIds.size !== map.labels.length || map.labels.some((label) => !validIdentifier(label.id))) {
    add({ level: "error", code: "label-id", messageKey: "validation.label-id", params: { count: MAX_MAP_OBJECT_ID_LENGTH } });
  }
  if (map.labels.some((label) => unicodeLength(label.text) > MAX_MAP_LABEL_LENGTH)) {
    add({ level: "error", code: "label-text", messageKey: "validation.label-text", params: { count: MAX_MAP_LABEL_LENGTH } });
  }
  if (map.labels.some((label) => !validFinitePoint(label.position))) {
    add({ level: "error", code: "label-position", messageKey: "validation.label-position" });
  }
  if (map.labels.some((label) => !label.fontFamily.trim()
    || unicodeLength(label.fontFamily) > MAX_MAP_LABEL_FONT_LENGTH
    || !Number.isFinite(label.fontSize) || label.fontSize < 8 || label.fontSize > 160
    || !Number.isFinite(label.strokeWidth) || label.strokeWidth < 0 || label.strokeWidth > 20
    || !isCanonicalHexColor(label.color) || !isCanonicalHexColor(label.strokeColor))) {
    add({ level: "error", code: "label-style", messageKey: "validation.label-style", params: { count: MAX_MAP_LABEL_FONT_LENGTH } });
  }
  if (map.labels.some((label) => !validObjectTransform(label))) {
    add({ level: "error", code: "label-transform", messageKey: "validation.label-transform" });
  }
  const visualLayers = Array.isArray(map.visualLayers) ? map.visualLayers : [];
  if (visualLayers.length === 0 || visualLayers.length > 128) {
    add({ level: "error", code: "visual-layer-capacity", messageKey: "validation.visual-layer-capacity" });
  }
  const visualLayerIds = new Set(visualLayers.map((layer) => layer.id));
  if (visualLayerIds.size !== visualLayers.length) {
    add({ level: "error", code: "visual-layer-id", messageKey: "validation.visual-layer-id" });
  }
  if (visualLayers.filter((layer) => layer.kind === "map").length !== 1) {
    add({ level: "error", code: "visual-layer-map", messageKey: "validation.visual-layer-map" });
  }
  if (visualLayers.some((layer) => !Number.isFinite(layer.opacity) || layer.opacity < 0 || layer.opacity > 1)) {
    add({ level: "error", code: "visual-layer-opacity", messageKey: "validation.visual-layer-opacity" });
  }
  if (visualLayers.some((layer) => layer.kind === "linework" && (
    layer.strokes.length > 5000 || layer.strokes.some((stroke) => stroke.points.length < 2 || stroke.points.length > 20_000)
  ))) {
    add({ level: "error", code: "linework-data", messageKey: "validation.linework-data" });
  }
  if (visualLayers.some((layer) => layer.kind === "paint" && (
    layer.strokes.length > 5000 || layer.strokes.some((stroke) =>
      stroke.points.length < 1 || stroke.points.length > 20_000
      || stroke.points.some((point) => !validFinitePoint(point))
      || !validPaintStrokeMode(stroke.mode)
      || !validBoundaryPlacement(stroke.boundaryPlacement)
      || !validPaintFalloff(stroke.falloff)
      || !Number.isInteger(stroke.seed) || stroke.seed < 0 || stroke.seed > 0x7fffffff
      || !validFinitePoint(stroke.bounds)
      || !Number.isFinite(stroke.bounds.width) || stroke.bounds.width <= 0
      || !Number.isFinite(stroke.bounds.height) || stroke.bounds.height <= 0
      || !Number.isFinite(stroke.size) || stroke.size < 1 || stroke.size > 1024
      || !isCanonicalHexColor(stroke.color)
      || !unitInterval(stroke.opacity) || !unitInterval(stroke.hardness)
      || !Number.isFinite(stroke.spacing) || stroke.spacing < 0.01 || stroke.spacing > 2.5
      || !Number.isFinite(stroke.density) || stroke.density < 0.01 || stroke.density > 1
      || !Number.isFinite(stroke.scatter) || stroke.scatter < 0 || stroke.scatter > 2
      || !unitInterval(stroke.flow) || stroke.flow <= 0
      || !unitInterval(stroke.intensity) || stroke.intensity <= 0
      || stroke.iconAssetId !== null && (
        typeof stroke.iconAssetId !== "string" || !validIdentifier(stroke.iconAssetId)
      )
      || !Number.isFinite(stroke.iconRotation) || stroke.iconRotation < -180 || stroke.iconRotation > 180
      || !validPaintIconRotationMode(stroke.iconRotationMode)
      || !unitInterval(stroke.iconSizeJitter)
      || !Number.isFinite(stroke.iconAngleJitter) || stroke.iconAngleJitter < 0 || stroke.iconAngleJitter > 180
      || !validPaintIconTintMode(stroke.iconTintMode)
    )
  ))) {
    add({ level: "error", code: "paint-data", messageKey: "validation.paint-data" });
  }
  const assetIds = new Set(map.annotationAssets.map((asset) => asset.id));
  if (assetIds.size !== map.annotationAssets.length) {
    add({ level: "error", code: "annotation-asset-duplicate", messageKey: "validation.annotation-asset-duplicate" });
  }
  if (map.annotationAssets.some((asset) => !validIdentifier(asset.id))) {
    add({ level: "error", code: "annotation-asset-id", messageKey: "validation.annotation-asset-id", params: { count: MAX_MAP_OBJECT_ID_LENGTH } });
  }
  if (map.annotationAssets.some((asset) => !asset.name.trim()
    || unicodeLength(asset.name) > MAX_MAP_OBJECT_NAME_LENGTH
    || !Number.isInteger(asset.width) || asset.width < 1 || asset.width > 4096
    || !Number.isInteger(asset.height) || asset.height < 1 || asset.height > 4096
    || !["image/png", "image/jpeg", "image/webp"].includes(asset.mimeType))) {
    add({ level: "error", code: "annotation-asset-metadata", messageKey: "validation.annotation-asset-metadata", params: { count: MAX_MAP_OBJECT_NAME_LENGTH } });
  }
  if (visualLayers.some((layer) => layer.kind === "paint" && layer.strokes.some((stroke) =>
    stroke.mode === "icon" && (!stroke.iconAssetId || !assetIds.has(stroke.iconAssetId))
  ))) {
    add({ level: "error", code: "paint-icon-asset-missing", messageKey: "validation.paint-icon-asset-missing" });
  }
  const annotationIds = new Set(map.annotations.map((annotation) => annotation.id));
  if (annotationIds.size !== map.annotations.length
    || map.annotations.some((annotation) => !validIdentifier(annotation.id) || !validIdentifier(annotation.assetId))) {
    add({ level: "error", code: "annotation-id", messageKey: "validation.annotation-id", params: { count: MAX_MAP_OBJECT_ID_LENGTH } });
  }
  if (map.annotations.some((annotation) => !annotation.name.trim() || unicodeLength(annotation.name) > MAX_MAP_OBJECT_NAME_LENGTH)) {
    add({ level: "error", code: "annotation-name", messageKey: "validation.annotation-name", params: { count: MAX_MAP_OBJECT_NAME_LENGTH } });
  }
  for (const annotation of map.annotations) {
    if (!assetIds.has(annotation.assetId)) {
      add({ level: "error", code: "annotation-asset-missing", messageKey: "validation.annotation-asset-missing", params: { name: annotation.name } });
    }
    if (!validFinitePoint(annotation.position)) {
      add({ level: "error", code: "annotation-position-invalid", messageKey: "validation.annotation-position-invalid", params: { name: annotation.name } });
    } else if (annotation.position.x < 0 || annotation.position.y < 0 || annotation.position.x > map.width || annotation.position.y > map.height) {
      add({ level: "warning", code: "annotation-position", messageKey: "validation.annotation-position", params: { name: annotation.name } });
    }
    if (!Number.isFinite(annotation.size) || annotation.size < 8 || annotation.size > 256) {
      add({ level: "error", code: "annotation-size", messageKey: "validation.annotation-size", params: { name: annotation.name } });
    }
    if (!validObjectTransform(annotation)) {
      add({ level: "error", code: "annotation-transform", messageKey: "validation.annotation-transform", params: { name: annotation.name } });
    }
  }
  return issues;
}

function unicodeLength(value: string): number {
  return Array.from(value).length;
}

function validIdentifier(value: string): boolean {
  return value.length > 0 && value === value.trim() && unicodeLength(value) <= MAX_MAP_OBJECT_ID_LENGTH;
}

function isCanonicalHexColor(value: string): boolean {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value);
}

function validNativeNumber(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  const rounded = Math.floor(value + 0.5);
  return rounded >= -2_147_483_648 && rounded <= 2_147_483_647;
}

function validFinitePoint(value: { x: number; y: number }): boolean {
  return Number.isFinite(value.x) && Number.isFinite(value.y);
}

function validPaintStrokeMode(value: string): boolean {
  return value === "normal" || value === "dissolve" || value === "airbrush"
    || value === "icon" || value === "blur" || value === "sharpen" || value === "erase";
}

function validPaintFalloff(value: string): boolean {
  return value === "linear" || value === "exponential" || value === "soft";
}

function validPaintIconRotationMode(value: string): boolean {
  return value === "fixed" || value === "follow-path";
}

function validPaintIconTintMode(value: string): boolean {
  return value === "none" || value === "tint" || value === "colorize";
}

function validBoundaryPlacement(value: string): boolean {
  return value === "above" || value === "below";
}

function unitInterval(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function validNativePoint(value: { x: number; y: number }): boolean {
  return validNativeNumber(value.x) && validNativeNumber(value.y);
}

function validNativeRect(value: { x: number; y: number; width: number; height: number }): boolean {
  return validNativePoint(value)
    && value.width > 0
    && value.height > 0
    && validNativeNumber(value.width)
    && validNativeNumber(value.height);
}

function validObjectTransform(value: {
  opacity: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
  skewY: number;
  bend: number;
}): boolean {
  const values = [
    value.opacity,
    value.rotation,
    value.scaleX,
    value.scaleY,
    value.skewX,
    value.skewY,
    value.bend
  ];
  return values.every(Number.isFinite)
    && value.opacity >= 0 && value.opacity <= 1
    && value.rotation >= -180 && value.rotation <= 180
    && value.scaleX >= MIN_MAP_OBJECT_SCALE
    && value.scaleY >= MIN_MAP_OBJECT_SCALE
    && value.skewX >= -60 && value.skewX <= 60
    && value.skewY >= -60 && value.skewY <= 60
    && value.bend >= -1 && value.bend <= 1;
}

export function validateProject(project: MapProject): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const mapIds = new Set<number>();
  if (project.maps.length === 0) issues.push({ level: "error", code: "empty-project", messageKey: "validation.empty-project" });
  if (project.maps.length > 32) issues.push({ level: "error", code: "map-capacity", messageKey: "validation.map-capacity" });
  for (const map of project.maps) {
    if (!Number.isInteger(map.mapId) || map.mapId <= 0 || map.mapId > MAX_MAP_ID) {
      issues.push({ level: "error", code: "invalid-map-id", messageKey: "validation.invalid-map-id", params: { id: map.mapId }, mapId: map.mapId });
    }
    if (mapIds.has(map.mapId)) {
      issues.push({ level: "error", code: "duplicate-map-id", messageKey: "validation.duplicate-map-id", params: { id: map.mapId }, mapId: map.mapId });
    }
    mapIds.add(map.mapId);
    issues.push(...validateMap(map));
  }
  if (!mapIds.has(project.activeMapId)) {
    issues.push({ level: "error", code: "missing-active-map", messageKey: "validation.missing-active-map" });
  }
  return issues;
}

export function hasValidationErrors(issues: ValidationIssue[]): boolean {
  return issues.some((issue) => issue.level === "error");
}
