import { retainRuntimeExportAsset } from '@wc2/project';
import {
  effectiveAdjacency,
  parseMapRoundtrip,
  parseOneWayEdges,
  parseAreaEntryCosts,
  normalizeAreaEffects,
  nativeVisualBaseline,
  normalizeMapStyle,
  isDefaultGeneratedAreaColor,
  type LegacyPackageSource,
  type AreaEffects,
  type MapAnnotation,
  type MapAnnotationAsset,
  type MapArea,
  type MapDocument,
  type MapLabel,
  type MapObjectGroup,
  type Point,
  type SourceAsset
} from "@wc2/domain";
import { t } from "@wc2/i18n";
import { parseAreaCombatBonus } from "@wc2/domain";
import { decodeAdjacency } from "@wc2/wc2-codec";
import { restoreNativeVisualSource, restoreEditorSource } from "@wc2/project";
import { hasValidationErrors, validateMap } from "@wc2/validation";
import type { NativeMapFileGroup } from "./file-index";
import type { NamedNativeFile } from "./types";
import { readLegacyPackageMetadata } from "./legacy-package";

type UnknownRecord = Record<string, unknown>;

interface NativePackageFileInventory {
  native: string[];
  runtime: string[];
  metadata: string[];
  editorAssets: string[];
  source?: string;
}

export interface NativePackageMapMetadata {
  legacySource?: LegacyPackageSource;
  mapId: number;
  name: string;
  width: number;
  height: number;
  gridSize: number;
  areaCount: number;
  wrapX?: boolean;
  directedAdjacency?: boolean;
  sourceAreaTypeTokens?: Record<number, string>;
  unmappedAreaIds?: number[];
  files: NativePackageFileInventory;
}

export interface NativePackageMetadata {
  version: 1 | 2 | 3 | 4;
  mapIds: number[];
  maps: NativePackageMapMetadata[];
  filesByPath: Map<string, NamedNativeFile>;
}

const fatalTextDecoder = new TextDecoder("utf-8", { fatal: true });
const supportedImageTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

function invalidManifest(): never {
  throw new Error(t("error.nativePackageManifestInvalid"));
}

function invalidPackagePath(name: string): never {
  throw new Error(t("error.nativePackagePathInvalid", { name }));
}

function duplicateFile(name: string): never {
  throw new Error(t("error.nativePackageDuplicateFile", { name }));
}

function unsupportedPackage(format: unknown, version: unknown): never {
  throw new Error(t("error.nativePackageUnsupported", {
    format: String(format),
    version: String(version)
  }));
}

function invalidMetadata(name: string): never {
  throw new Error(t("error.nativePackageMetadataInvalid", { name }));
}

function missingFile(name: string): never {
  throw new Error(t("error.nativePackageFileMissing", { name }));
}

function metadataMismatch(name: string): never {
  throw new Error(t("error.nativePackageMetadataMismatch", { name }));
}

function record(value: unknown, name: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalidMetadata(name);
  return value as UnknownRecord;
}

function knownRecord(value: unknown, keys: string[], name: string): UnknownRecord {
  const item = record(value, name);
  const unknown = Object.keys(item).find(key => !keys.includes(key));
  if (unknown) throw new Error(`地图数据 ${name}.${unknown} 尚不受支持，已保留原文件，不能丢弃该字段后保存。`);
  return item;
}

function compatibleRecord(value: unknown, keys: string[], name: string, legacy: boolean): UnknownRecord {
  if (!legacy) return knownRecord(value, keys, name);
  const item = record(value, name);
  
  return Object.fromEntries(Object.entries(item).filter(([key]) => keys.includes(key)));
}

function manifestRecord(value: unknown): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalidManifest();
  return value as UnknownRecord;
}

function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) invalidMetadata(name);
  return value;
}

function integer(value: unknown, name: string): number {
  const result = finite(value, name);
  if (!Number.isInteger(result)) invalidMetadata(name);
  return result;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string") invalidMetadata(name);
  return value;
}

function bool(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") invalidMetadata(name);
  return value;
}

function normalizePackagePath(value: string): string {
  const normalized = value.replaceAll("\\", "/");
  const parts = normalized.split("/");
  if (!normalized
    || value.includes("\\")
    || value.includes("\0")
    || normalized.startsWith("/")
    || /^[a-zA-Z]:/.test(normalized)
    || parts.some((part) => !part || part === "." || part === "..")) {
    invalidPackagePath(value);
  }
  return parts.join("/");
}

function pathKey(value: string): string {
  return normalizePackagePath(value).toLowerCase();
}

function manifestStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) invalidManifest();
  const result = value.map((item) => {
    if (typeof item !== "string") invalidManifest();
    return normalizePackagePath(item);
  });
  if (new Set(result.map((item) => item.toLowerCase())).size !== result.length) {
    duplicateFile(result.find((item, index) => (
      result.findIndex((candidate) => candidate.toLowerCase() === item.toLowerCase()) !== index
    )) ?? "manifest.json");
  }
  return result;
}

function manifestInteger(value: unknown): number {
  if (!Number.isSafeInteger(value)) invalidManifest();
  return value as number;
}

function parseInventory(value: unknown): NativePackageFileInventory {
  const item = knownRecord(value, ["native", "runtime", "metadata", "editorAssets", "source"], "manifest.files");
  const source = item.source;
  if (source !== undefined && source !== null && typeof source !== "string") invalidManifest();
  return {
    native: manifestStringArray(item.native),
    runtime: manifestStringArray(item.runtime),
    metadata: manifestStringArray(item.metadata),
    editorAssets: manifestStringArray(item.editorAssets),
    ...(typeof source === "string" ? { source: normalizePackagePath(source) } : {})
  };
}

function parseMapManifest(value: unknown, version: 3 | 4): NativePackageMapMetadata {
  const item = knownRecord(value, ["mapId", "name", "width", "height", "gridSize", "areaCount", "sourceMapIncluded", "compatibility", "files"], "manifest.map");
  if (typeof item.name !== "string") invalidManifest();
  const mapId = manifestInteger(item.mapId);
  const width = manifestInteger(item.width);
  const height = manifestInteger(item.height);
  const gridSize = manifestInteger(item.gridSize);
  const areaCount = manifestInteger(item.areaCount);
  if (mapId < 1 || width < 1 || height < 1 || gridSize < 1 || areaCount < 1) invalidManifest();
  let wrapX: boolean | undefined;
  let directedAdjacency: boolean | undefined;
  let sourceAreaTypeTokens: Record<number, string> | undefined;
  let unmappedAreaIds: number[] | undefined;
  if (version === 4 && item.compatibility !== undefined && item.compatibility !== null) {
    const compatibility = knownRecord(item.compatibility, ["unmappedAreaIds", "wrapX", "directedAdjacency", "signedEconomy", "sourceAreaTypeTokens", "runtimeVisualsMode", "runtimeVisualsComplete"], "manifest.compatibility");
    if (compatibility.unmappedAreaIds !== undefined) {
      if (!Array.isArray(compatibility.unmappedAreaIds)) invalidManifest();
      unmappedAreaIds = compatibility.unmappedAreaIds.map(manifestInteger);
      if (new Set(unmappedAreaIds).size !== unmappedAreaIds.length || unmappedAreaIds.some(id => id < 0 || id >= areaCount)) invalidManifest();
    }
    if (compatibility.wrapX !== undefined) {
      if (typeof compatibility.wrapX !== "boolean") invalidManifest();
      wrapX = compatibility.wrapX;
    }
    if (compatibility.directedAdjacency !== undefined) {
      if (typeof compatibility.directedAdjacency !== "boolean") invalidManifest();
      directedAdjacency = compatibility.directedAdjacency;
    }
    if (compatibility.sourceAreaTypeTokens !== undefined) {
      sourceAreaTypeTokens = {};
      for (const [id, token] of Object.entries(manifestRecord(compatibility.sourceAreaTypeTokens))) {
        const areaId = Number(id);
        if (!Number.isSafeInteger(areaId) || String(areaId) !== id || areaId < 0 || areaId >= areaCount
          || typeof token !== "string" || token.length === 0 || [...token].length > 128 || /[\u0000-\u001f\u007f-\u009f]/u.test(token)) invalidManifest();
        sourceAreaTypeTokens[areaId] = token;
      }
    }
  }
  return {
    mapId,
    name: item.name,
    width,
    height,
    gridSize,
    areaCount,
    ...(wrapX === undefined ? {} : { wrapX }),
    ...(directedAdjacency === undefined ? {} : { directedAdjacency }),
    ...(sourceAreaTypeTokens === undefined ? {} : { sourceAreaTypeTokens }),
    ...(unmappedAreaIds === undefined ? {} : { unmappedAreaIds }),
    files: parseInventory(item.files)
  };
}

function parseJson(file: NamedNativeFile): unknown {
  try {
    return JSON.parse(fatalTextDecoder.decode(file.data));
  } catch {
    invalidMetadata(file.name);
  }
}

function findRootManifest(files: NamedNativeFile[]): NamedNativeFile | undefined {
  return files.find((file) => file.name.replaceAll("\\", "/").toLowerCase() === "manifest.json");
}

export function readNativePackageMetadata(files: NamedNativeFile[]): NativePackageMetadata | undefined {
  const manifestFile = findRootManifest(files);
  if (!manifestFile) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fatalTextDecoder.decode(manifestFile.data));
  } catch {
    invalidMetadata(manifestFile.name);
  }
  const raw = manifestRecord(parsed);
  const filesByPath = new Map<string, NamedNativeFile>();
  for (const file of files) {
    const key = pathKey(file.name);
    if (filesByPath.has(key)) duplicateFile(file.name);
    filesByPath.set(key, file);
  }
  if (raw.format === "wc2-map-package" && ([1, 2].includes(Number(raw.version))
    || raw.version === 3 && Array.isArray(raw.maps) && raw.maps.length > 0
      && raw.maps.every(map => !!map && typeof map === "object" && !("files" in map)))) {
    return readLegacyPackageMetadata(raw, filesByPath);
  }
  const item = knownRecord(parsed, ["format", "version", "createdAt", "mapIds", "contentScope", "mapCoreComplete", "runtimeTextures", "tiledExport", "maps"], "manifest");
  if (item.format !== "wc2-map-package" || (item.version !== 3 && item.version !== 4)) {
    unsupportedPackage(item.format, item.version);
  }
  if (item.contentScope !== "map-only" || item.mapCoreComplete !== true || !Array.isArray(item.maps)) invalidManifest();
  const version = item.version;
  const maps = item.maps.map((map) => parseMapManifest(map, version));
  if (maps.length === 0) invalidManifest();
  const mapIds = Array.isArray(item.mapIds) ? item.mapIds.map(manifestInteger) : invalidManifest();
  if (new Set(mapIds).size !== mapIds.length
    || new Set(maps.map((map) => map.mapId)).size !== maps.length
    || mapIds.length !== maps.length
    || mapIds.some((id, index) => maps[index]?.mapId !== id)) {
    invalidManifest();
  }

  const declaredPaths = new Set(["manifest.json", "maplist.xml"]);
  for (const name of declaredPaths) {
    if (!filesByPath.has(name)) missingFile(name);
  }
  for (const map of maps) {
    for (const path of [
      ...map.files.native,
      ...map.files.runtime,
      ...map.files.metadata,
      ...map.files.editorAssets,
      ...(map.files.source ? [map.files.source] : [])
    ]) {
      const key = pathKey(path);
      if (declaredPaths.has(key)) duplicateFile(path);
      declaredPaths.add(key);
      if (!filesByPath.has(key)) missingFile(path);
    }
  }
  const unexpected = [...filesByPath.entries()].find(([key]) => !declaredPaths.has(key));
  if (unexpected) {
    throw new Error(t("error.nativePackageUnexpectedFile", { name: unexpected[1].name }));
  }
  return { version, mapIds, maps, filesByPath };
}

function declaredFile(
  metadata: NativePackageMetadata,
  map: NativePackageMapMetadata,
  name: string,
  inventory: keyof Pick<NativePackageFileInventory, "native" | "metadata" | "editorAssets">
): NamedNativeFile {
  const key = pathKey(name);
  if (!map.files[inventory].some((path) => pathKey(path) === key)) missingFile(name);
  const file = metadata.filesByPath.get(key);
  if (!file) missingFile(name);
  return file;
}

function assertCoreFiles(
  metadata: NativePackageMetadata,
  descriptor: NativePackageMapMetadata,
  group: NativeMapFileGroup
): void {
  const expected: Array<[NamedNativeFile | undefined, string]> = [
    [group.areaData, `area${group.mapId}.bin`],
    [group.areaMark, `areamark${group.mapId}.raw`],
    [group.adjacency, `adjion${group.mapId}.bin`],
    [group.economy, `areatax${group.mapId}.xml`]
  ];
  for (const [file, name] of expected) {
    if (!file) missingFile(name);
    declaredFile(metadata, descriptor, file.name, "native");
    const basename = name.toLowerCase();
    const candidates = [...metadata.filesByPath.values()].filter((candidate) => (
      candidate.name.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase() === basename
    ));
    if (candidates.length !== 1) invalidManifest();
  }
}

function point(value: unknown, name: string): Point {
  const item = knownRecord(value, ["x", "y"], name);
  return { x: finite(item.x, name), y: finite(item.y, name) };
}

function samePoint(left: Point, right: Point): boolean {
  return left.x === right.x && left.y === right.y;
}

function parseEffects(value: unknown, name: string): AreaEffects {
  const item = knownRecord(value === undefined ? {} : value, Object.keys(normalizeAreaEffects(undefined)), name);
  const normalized = normalizeAreaEffects(item);
  for (const key of Object.keys(normalized) as Array<keyof AreaEffects>) {
    if (item[key] === undefined) continue;
    if (typeof item[key] !== "number" || !Number.isFinite(item[key]) || item[key] !== normalized[key]) {
      invalidMetadata(name);
    }
  }
  return normalized;
}

function parseArea(value: unknown, expected: MapArea, name: string, legacy: boolean): MapArea {
  const item = compatibleRecord(value, "id name color usesGlobalColor terrain visualTerrain movementCost entryCosts unitCapacity attackBonus defenseBonus type tax industry bounds anchors tags effects".split(" "), name, legacy);
  const id = integer(item.id, name);
  const terrain = text(item.terrain, name);
  const type = text(item.type, name);
  if (terrain !== "land" && terrain !== "sea") invalidMetadata(name);
  const boundsItem = knownRecord(item.bounds, ["x", "y", "width", "height"], name);
  const bounds = {
    x: finite(boundsItem.x, name),
    y: finite(boundsItem.y, name),
    width: finite(boundsItem.width, name),
    height: finite(boundsItem.height, name)
  };
  const anchorsItem = knownRecord(item.anchors, ["army", "construction", "installation"], name);
  const anchors = {
    army: point(anchorsItem.army, name),
    construction: point(anchorsItem.construction, name),
    installation: point(anchorsItem.installation, name)
  };
  if (legacy) {
    
    for (const key of ["x", "y", "width", "height"] as const) bounds[key] = Math.round(bounds[key]);
    for (const anchor of Object.values(anchors)) {
      anchor.x = Math.round(anchor.x);
      anchor.y = Math.round(anchor.y);
    }
  }
  const tags = Array.isArray(item.tags) && item.tags.every((tag) => typeof tag === "string")
    ? [...item.tags] as string[]
    : invalidMetadata(name);
  const tax = integer(item.tax, name);
  const industry = integer(item.industry, name);
  const movementCost = item.movementCost === undefined ? expected.movementCost ?? 1 : integer(item.movementCost, name);
  const entryCosts = parseAreaEntryCosts(item.entryCosts ?? expected.entryCosts, id);
  const expectedCosts = parseAreaEntryCosts(expected.entryCosts, id);
  const canonicalCosts = (value: Record<number, number>): string => JSON.stringify(
    Object.fromEntries(Object.entries(value).sort(([left], [right]) => Number(left) - Number(right)))
  );
  if (canonicalCosts(entryCosts) !== canonicalCosts(expectedCosts)) metadataMismatch(name);
  const unitCapacity = item.unitCapacity === undefined ? expected.unitCapacity ?? 4 : integer(item.unitCapacity, name);
  const attackBonus = item.attackBonus === undefined ? expected.attackBonus : parseAreaCombatBonus(item.attackBonus);
  const defenseBonus = item.defenseBonus === undefined ? expected.defenseBonus : parseAreaCombatBonus(item.defenseBonus);
  const visualTerrain = item.visualTerrain;
  if (movementCost < 1 || movementCost > 99 || unitCapacity < 1 || unitCapacity > 4
    || visualTerrain !== undefined && visualTerrain !== "land" && visualTerrain !== "sea") invalidMetadata(name);
  if (id !== expected.id
    || terrain !== expected.terrain
    || tax !== expected.tax
    || industry !== expected.industry
    || type !== expected.type
    || movementCost !== (expected.movementCost ?? 1)
    || unitCapacity !== (expected.unitCapacity ?? 4)
    || attackBonus !== expected.attackBonus || defenseBonus !== expected.defenseBonus
    || bounds.x !== expected.bounds.x
    || bounds.y !== expected.bounds.y
    || bounds.width !== expected.bounds.width
    || bounds.height !== expected.bounds.height
    || !samePoint(anchors.army, expected.anchors.army)
    || !samePoint(anchors.construction, expected.anchors.construction)
    || !samePoint(anchors.installation, expected.anchors.installation)) {
    metadataMismatch(name);
  }
  if (type !== "normal" && type !== "capital" && type !== "port" && type !== "large city" && type !== "normal city") {
    invalidMetadata(name);
  }
  return {
    id,
    name: text(item.name, name),
    color: text(item.color, name),
    usesGlobalColor: item.usesGlobalColor === undefined ? isDefaultGeneratedAreaColor(text(item.color, name)) : bool(item.usesGlobalColor, name),
    terrain,
    ...(visualTerrain === undefined ? {} : { visualTerrain }),
    movementCost,
    entryCosts,
    unitCapacity,
    attackBonus, defenseBonus,
    type,
    tax,
    industry,
    bounds,
    anchors,
    tags,
    effects: parseEffects(item.effects, name)
  };
}

function parseAreas(value: unknown, map: MapDocument, name: string, legacy = false): Record<number, MapArea> {
  if (!Array.isArray(value) || value.length !== Object.keys(map.areas).length) metadataMismatch(name);
  const result: Record<number, MapArea> = {};
  for (const candidate of value) {
    const item = record(candidate, name);
    const id = integer(item.id, name);
    const expected = map.areas[id];
    if (!expected || result[id]) metadataMismatch(name);
    result[id] = parseArea(candidate, expected, name, legacy);
  }
  for (let id = 0; id < value.length; id += 1) {
    if (!result[id]) metadataMismatch(name);
  }
  return result;
}

function parseAdjacencyRecord(value: unknown, areaCount: number, name: string): Record<number, number[]> {
  const item = record(value, name);
  if (Object.keys(item).length !== areaCount) metadataMismatch(name);
  const result: Record<number, number[]> = {};
  for (let id = 0; id < areaCount; id += 1) {
    const neighbors = item[id];
    if (!Array.isArray(neighbors)
      || neighbors.some((neighbor) => !Number.isInteger(neighbor))
      || new Set(neighbors).size !== neighbors.length) {
      invalidMetadata(name);
    }
    result[id] = [...neighbors] as number[];
  }
  return result;
}

function parseAdjacency(value: unknown, areaCount: number, name: string): {
  adjacency: Record<number, number[]>;
  blockedEdges: string[];
  oneWayEdges: MapDocument["oneWayEdges"];
} {
  const item = record(value, name);
  const blockedEdges = Array.isArray(item.blockedEdges) && item.blockedEdges.every((edge) => typeof edge === "string")
    ? [...item.blockedEdges] as string[]
    : invalidMetadata(name);
  const adjacency = parseAdjacencyRecord(item.adjacency, areaCount, name);
  return {
    adjacency,
    blockedEdges,
    oneWayEdges: item.oneWayEdges === undefined ? undefined : parseOneWayEdges(item.oneWayEdges, adjacency)
  };
}

function objectGroup(value: unknown, name: string): MapObjectGroup {
  const item = knownRecord(value, ["id", "name"], name);
  return { id: text(item.id, name), name: text(item.name, name) };
}

function parseObjectGroups(value: unknown, name: string): MapObjectGroup[] {
  if (!Array.isArray(value)) invalidMetadata(name);
  return value.map((group) => objectGroup(group, name));
}

function objectPosition(item: UnknownRecord, name: string): Point {
  return point(item.position, name);
}

function objectGroupId(value: unknown, name: string): string | null {
  if (value === null) return null;
  return text(value, name);
}

function boundaryPlacement(value: unknown, name: string): "above" | "below" | "inherit" {
  if (value !== "above" && value !== "below" && value !== "inherit") invalidMetadata(name);
  return value;
}

function parseLabel(value: unknown, name: string, legacy: boolean): MapLabel {
  const item = compatibleRecord(value, "id text groupId boundaryPlacement position fontFamily fontSize color strokeColor strokeWidth align rotation scaleX scaleY skewX skewY bend opacity visible".split(" "), name, legacy);
  const align = item.align;
  if (align !== "left" && align !== "center" && align !== "right") invalidMetadata(name);
  return {
    id: text(item.id, name),
    text: text(item.text, name),
    groupId: objectGroupId(item.groupId === undefined ? null : item.groupId, name),
    boundaryPlacement: boundaryPlacement(item.boundaryPlacement === undefined ? "inherit" : item.boundaryPlacement, name),
    position: objectPosition(item, name),
    fontFamily: text(item.fontFamily, name),
    fontSize: finite(item.fontSize, name),
    color: text(item.color, name),
    strokeColor: text(item.strokeColor, name),
    strokeWidth: finite(item.strokeWidth, name),
    align,
    rotation: finite(item.rotation, name),
    scaleX: finite(item.scaleX === undefined ? 1 : item.scaleX, name),
    scaleY: finite(item.scaleY === undefined ? 1 : item.scaleY, name),
    skewX: finite(item.skewX === undefined ? 0 : item.skewX, name),
    skewY: finite(item.skewY === undefined ? 0 : item.skewY, name),
    bend: finite(item.bend === undefined ? 0 : item.bend, name),
    opacity: finite(item.opacity === undefined ? 1 : item.opacity, name),
    visible: bool(item.visible, name)
  };
}

function parseLabels(value: unknown, name: string, legacy = false): MapLabel[] {
  if (!Array.isArray(value)) invalidMetadata(name);
  return value.map((label) => parseLabel(label, name, legacy));
}

function parseAnnotation(value: unknown, name: string, legacy: boolean): MapAnnotation {
  const item = compatibleRecord(value, "id assetId name groupId boundaryPlacement position size rotation scaleX scaleY skewX skewY bend opacity visible".split(" "), name, legacy);
  return {
    id: text(item.id, name),
    assetId: text(item.assetId, name),
    name: text(item.name, name),
    groupId: objectGroupId(item.groupId === undefined ? null : item.groupId, name),
    boundaryPlacement: boundaryPlacement(item.boundaryPlacement === undefined ? "inherit" : item.boundaryPlacement, name),
    position: objectPosition(item, name),
    size: finite(item.size, name),
    rotation: finite(item.rotation, name),
    scaleX: finite(item.scaleX === undefined ? 1 : item.scaleX, name),
    scaleY: finite(item.scaleY === undefined ? 1 : item.scaleY, name),
    skewX: finite(item.skewX === undefined ? 0 : item.skewX, name),
    skewY: finite(item.skewY === undefined ? 0 : item.skewY, name),
    bend: finite(item.bend === undefined ? 0 : item.bend, name),
    opacity: finite(item.opacity === undefined ? 1 : item.opacity, name),
    visible: bool(item.visible, name)
  };
}

function parseAnnotations(value: unknown, name: string, legacy = false): MapAnnotation[] {
  if (!Array.isArray(value)) invalidMetadata(name);
  return value.map((annotation) => parseAnnotation(annotation, name, legacy));
}

function bytesMatchMime(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === "image/png") {
    return bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
      .every((value, index) => bytes[index] === value);
  }
  if (mimeType === "image/jpeg") {
    return bytes.length >= 4
      && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
  }
  if (mimeType === "image/webp") {
    if (bytes.length < 20
      || String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF"
      || String.fromCharCode(...bytes.subarray(8, 12)) !== "WEBP") return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return view.getUint32(4, true) + 8 === bytes.length;
  }
  return false;
}

function toDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = "";
  const chunkSize = 32768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function imageAsset(bytes: Uint8Array, name: string, mimeType: string): SourceAsset {
  if (!supportedImageTypes.has(mimeType) || !bytesMatchMime(bytes, mimeType)) invalidMetadata(name);
  if (typeof document !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = new Blob([bytes.slice()], { type: mimeType });
    return { name, mimeType, dataUrl: URL.createObjectURL(blob), blob };
  }
  return { name, mimeType, dataUrl: toDataUrl(bytes, mimeType) };
}

function parseAnnotationAssets(
  value: unknown,
  metadata: NativePackageMetadata,
  descriptor: NativePackageMapMetadata,
  name: string
): MapAnnotationAsset[] {
  if (!Array.isArray(value)) invalidMetadata(name);
  return value.map((candidate) => {
    const item = record(candidate, name);
    const fileName = text(item.file, name);
    const file = declaredFile(metadata, descriptor, fileName, "editorAssets");
    const assetName = text(item.name, name);
    const mimeType = text(item.mimeType, name);
    return {
      ...imageAsset(file.data, assetName, mimeType),
      id: text(item.id, name),
      width: integer(item.width, name),
      height: integer(item.height, name)
    };
  });
}

function metadataFile(
  metadata: NativePackageMetadata,
  descriptor: NativePackageMapMetadata,
  basename: string,
  required = true
): NamedNativeFile | undefined {
  const expected = `maps/${descriptor.mapId}/${basename}`;
  const declared = descriptor.files.metadata.find((path) => pathKey(path) === pathKey(expected));
  if (!declared) {
    if (required) missingFile(expected);
    return undefined;
  }
  return declaredFile(metadata, descriptor, declared, "metadata");
}

function normalizedAdjacency(value: Record<number, number[]>): Record<number, number[]> {
  return Object.fromEntries(Object.entries(value).map(([id, neighbors]) => [
    id,
    [...neighbors].sort((left, right) => left - right)
  ]));
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function imageMimeFromPath(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  invalidMetadata(name);
}

export async function restoreNativePackageEditorSource(map: MapDocument, metadata: NativePackageMetadata,
  descriptor: NativePackageMapMetadata, visuals: NamedNativeFile[]): Promise<MapDocument> {
  const baseline = metadataFile(metadata, descriptor, "editor-project.json", false);
  const projectPath = `maps/${map.mapId}/editor-project.wc2map`;
  const hasProject = descriptor.files.editorAssets.some(path => pathKey(path) === pathKey(projectPath));
  if (!baseline && !hasProject) return map;
  if (!baseline || !hasProject) throw new Error("地图包缺少完整编辑源数据，不能按完整无损地图打开。");
  const source = declaredFile(metadata, descriptor, projectPath, "editorAssets");
  const restored = await restoreEditorSource(map, source.data, parseJson(baseline), visuals);
  if (hasValidationErrors(validateMap(restored))) invalidMetadata(projectPath);
  const overviewPath = `maps/${map.mapId}/assets/minimap-overview.webp`;
  if (descriptor.files.editorAssets.some(path => pathKey(path) === pathKey(overviewPath))) {
    retainRuntimeExportAsset(restored, 'overview', declaredFile(metadata, descriptor, overviewPath, 'editorAssets').data);
  }
  if (descriptor.files.source) {
    const bakedSource = metadata.filesByPath.get(pathKey(descriptor.files.source));
    if (!bakedSource) missingFile(descriptor.files.source);
    retainRuntimeExportAsset(restored, 'bakedMap', bakedSource.data);
  }
  return restored;
}

export function applyNativePackageMetadata(
  map: MapDocument,
  group: NativeMapFileGroup,
  metadata: NativePackageMetadata,
  descriptor: NativePackageMapMetadata
): void {
  assertCoreFiles(metadata, descriptor, group);
  const areaCount = Object.keys(map.areas).length;
  if (descriptor.mapId !== map.mapId
    || descriptor.width !== map.width
    || descriptor.height !== map.height
    || descriptor.gridSize !== map.gridSize
    || descriptor.areaCount !== areaCount) {
    metadataMismatch(`map ${descriptor.mapId}`);
  }

  map.name = descriptor.name;
  const legacy = descriptor.legacySource !== undefined;
  if (descriptor.legacySource) map.legacyPackage = descriptor.legacySource;
  if (descriptor.unmappedAreaIds && !sameJson([...descriptor.unmappedAreaIds].sort((a,b)=>a-b), [...(map.unmappedAreaIds ?? [])].sort((a,b)=>a-b))) {
    metadataMismatch(`map ${descriptor.mapId} unmappedAreaIds`);
  }
  if (descriptor.wrapX !== undefined) map.wrapX = descriptor.wrapX;
  const areasFile = metadataFile(metadata, descriptor, "areas.json", !legacy);
  if (areasFile) map.areas = parseAreas(parseJson(areasFile), map, areasFile.name, legacy);
  const roundtripFile = metadataFile(metadata, descriptor, "roundtrip.json", false);
  if (roundtripFile) {
    const roundtrip = parseMapRoundtrip(parseJson(roundtripFile))!;
    if (roundtrip.mapId !== map.mapId) metadataMismatch(roundtripFile.name);
    for (const id of Object.keys(roundtrip.origins)) {
      if (!map.areas[Number(id)]) metadataMismatch(roundtripFile.name);
    }
    map.roundtrip = roundtrip;
    for(const row of roundtrip.resourceEconomy?.areas ?? []) {
      const area = map.areas[row.areaId];
      if(!area) metadataMismatch(roundtripFile.name);
      area.resourceYields = Object.fromEntries(row.values.map(v=>[v.resource,v.amount]));
    }
    for (const area of Object.values(map.areas)) {
      area.sourceAreaIds = [...(roundtrip.origins[area.id] ?? [])];
      if (roundtrip.edits?.[area.id]) area.economyEdited = [...roundtrip.edits[area.id]!];
      if (roundtrip.resourceEconomy?.edits[area.id]) area.resourceEdits = [...roundtrip.resourceEconomy.edits[area.id]!];
    }
  }

  const adjacencyFile = metadataFile(metadata, descriptor, "adjacency.json", !legacy);
  const binaryAdjacency = decodeAdjacency(group.adjacency!.data, areaCount);
  if (adjacencyFile) {
    const parsedAdjacency = parseAdjacency(parseJson(adjacencyFile), areaCount, adjacencyFile.name);
    if (descriptor.directedAdjacency && parsedAdjacency.oneWayEdges === undefined) {
      
      
      if (parsedAdjacency.blockedEdges.length !== 0
        || !sameJson(normalizedAdjacency(parsedAdjacency.adjacency), normalizedAdjacency(binaryAdjacency))) {
        metadataMismatch(adjacencyFile.name);
      }
    } else {
      map.adjacency = parsedAdjacency.adjacency;
      map.blockedEdges = parsedAdjacency.blockedEdges;
      map.oneWayEdges = parsedAdjacency.oneWayEdges ?? map.oneWayEdges;
    }
  }
  const metadataEffectiveAdjacency = normalizedAdjacency(effectiveAdjacency(map));
  if (!sameJson(metadataEffectiveAdjacency, normalizedAdjacency(binaryAdjacency))) {
    metadataMismatch(adjacencyFile?.name ?? `adjion${map.mapId}.bin`);
  }

  const labelsFile = metadataFile(metadata, descriptor, "labels.json", !legacy);
  const annotationsFile = metadataFile(metadata, descriptor, "annotations.json", !legacy);
  const assetsFile = metadataFile(metadata, descriptor, "annotation-assets.json", !legacy);
  const labelGroupsFile = metadataFile(metadata, descriptor, "label-groups.json", false);
  const annotationGroupsFile = metadataFile(metadata, descriptor, "annotation-groups.json", false);
  map.labels = labelsFile ? parseLabels(parseJson(labelsFile), labelsFile.name, legacy) : [];
  map.annotations = annotationsFile ? parseAnnotations(parseJson(annotationsFile), annotationsFile.name, legacy) : [];
  map.annotationAssets = assetsFile ? parseAnnotationAssets(parseJson(assetsFile), metadata, descriptor, assetsFile.name) : [];
  map.labelGroups = labelGroupsFile ? parseObjectGroups(parseJson(labelGroupsFile), labelGroupsFile.name) : [];
  map.annotationGroups = annotationGroupsFile
    ? parseObjectGroups(parseJson(annotationGroupsFile), annotationGroupsFile.name)
    : [];

  if (descriptor.files.source) {
    const source = metadata.filesByPath.get(pathKey(descriptor.files.source));
    if (!source) missingFile(descriptor.files.source);
    map.background = imageAsset(source.data, source.name, imageMimeFromPath(source.name));
  }

  const visualsFile = metadataFile(metadata, descriptor, "native-visuals.json", false);
  if (visualsFile) {
    map.nativeVisuals = restoreNativeVisualSource(parseJson(visualsFile), relative => {
      const path = `maps/${descriptor.mapId}/${relative}`;
      return declaredFile(metadata, descriptor, path, "editorAssets").data;
    });
    const baseline = nativeVisualBaseline(map.nativeVisuals);
    map.style = normalizeMapStyle(baseline.style);
    for (const key of ["terrain", "borders", "background"] as const) {
      if (typeof baseline.layers[key] !== "boolean") invalidMetadata(visualsFile.name);
      map.layers[key] = baseline.layers[key]!;
    }
    delete map.background;
  }

  const issues = validateMap(map);
  if (hasValidationErrors(issues)) {
    invalidMetadata(`map ${descriptor.mapId}`);
  }
}
