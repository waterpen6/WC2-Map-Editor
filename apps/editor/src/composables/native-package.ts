import archiveLimits from "../../../../packages/archive-limits.json";
import { readRetainedRuntimeExport, NATIVE_ARTWORK_RENDERER_VERSION, nativeArtworkGridDigest, nativeArtworkFileDigest, nativeArtworkSourceDigest } from '@wc2/project';
import { writeRetainedRuntimeExport } from './retained-runtime-export';
import type { RuntimeAssetOptions } from '@wc2/runtime-assets';
import {
  MAX_NATIVE_AREA_COUNT,
  captureNativeVisualSource,
  needsNativeBoundaryUpgrade,
  exportMapRoundtrip,
  separateLegacyMapAnchors,
  type MapAnnotationAsset,
  type MapDocument,
  type MapProject
} from "@wc2/domain";
import { archiveNativeVisualSource, assertKnownMapObjects, createEditorSource, editorSourceGeometry, editorSourceVisualKey,
  editorSourceVisualDigest, isEditorSourceVisual, mapEntryByteLimit, readAssetBytes, StreamingArchiveWriter, type ArchiveChunkWriter } from "@wc2/project";
import { createRuntimeAssets, nativeArtworkHasEdits, type RuntimeAssetFile, type RuntimeAssetProgress } from "@wc2/runtime-assets";
import { exportNativeMap, parseNativeAtlasAreaIds, serializeMapList, sourceAreaTypeTokens, type NativeFile } from "@wc2/wc2-codec";
import { hasValidationErrors, validateProject } from "@wc2/validation";
import { t } from "@wc2/i18n";
import { ORIGINAL_AREA_TEXTURE_PATH, publicAssetUrl } from "./public-assets";
import { createNativeExportPainter } from "../render/native-export-painter";
import { upgradeProjectGeometry } from '../services/project-geometry-opening';
import { readExportGeometry } from "../render/export-geometry-source";
import { writeDesktopLog } from "../services/desktop-logging";
import { readExportMemory } from "./export-memory";
import { NativeArtworkWorkerClient } from "./native-artwork-client";
import { createBackgroundNativePackage } from './background-native-export';

export interface NativePackageProgress {
  percent: number;
  message: string;
  mapId?: number;
}

export interface NativePackageOptions {
  writeChunk?: ArchiveChunkWriter;
  backgroundTextureSize?: 512 | 1024;
  signal?: AbortSignal;
  onProgress?: (progress: NativePackageProgress) => void;
  onMemoryPressure?: () => void;
}

export interface NativePackageFileInventory {
  native: string[];
  runtime: string[];
  metadata: string[];
  editorAssets: string[];
  source?: string;
}

export interface NativePackageMapManifest {
  mapId: number;
  name: string;
  width: number;
  height: number;
  gridSize: number;
  areaCount: number;
  sourceMapIncluded: boolean;
  compatibility: {
    wrapX: boolean;
    unmappedAreaIds?: number[];
    sourceAreaTypeTokens?: Record<number, string>;
    runtimeVisualsMode: "zone-webp";
    runtimeVisualsComplete: boolean;
  };
  files: NativePackageFileInventory;
}

export interface NativePackageManifest {
  format: "wc2-map-package";
  version: 4;
  createdAt: string;
  mapIds: number[];
  contentScope: "map-only";
  mapCoreComplete: true;
  runtimeTextures: "remake-webp-fallback";
  tiledExport: true;
  maps: NativePackageMapManifest[];
}

interface NativePackageAnnotationAsset {
  id: string;
  name: string;
  mimeType: string;
  width: number;
  height: number;
  file: string;
}

const SOURCE_MAP_PIXEL_LIMIT = 16_000_000;
const MAX_NATIVE_PACKAGE_AREA_COUNT = MAX_NATIVE_AREA_COUNT;
const MAX_NATIVE_PACKAGE_ENTRY_COUNT = archiveLimits.maxEntries;
const MAX_NATIVE_PACKAGE_ENTRY_BYTES = archiveLimits.maxEntryBytes;
const MAX_NATIVE_PACKAGE_METADATA_BYTES = MAX_NATIVE_PACKAGE_ENTRY_BYTES;
const MAX_NATIVE_PACKAGE_BYTES = archiveLimits.maxArchiveBytes;
const SUPPORTED_ANNOTATION_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const utf8Encoder = new TextEncoder();

type NativePackageFileData = Blob | string | Uint8Array;

interface NativePackageBudget {
  totalBytes: number;
}

function addNativeFile(zip: StreamingArchiveWriter, budget: NativePackageBudget, file: NativeFile): Promise<void> {
  return addPackageFile(zip, budget, file.name, file.data);
}

function addRuntimeFile(zip: StreamingArchiveWriter, budget: NativePackageBudget, file: RuntimeAssetFile): Promise<void> {
  return addPackageFile(zip, budget, file.name, file.data);
}

async function addPackageFile(
  zip: StreamingArchiveWriter,
  budget: NativePackageBudget,
  name: string,
  data: NativePackageFileData,
  maximumBytes = mapEntryByteLimit(name)
): Promise<void> {
  const bytes = packageFileBytes(data);
  if (bytes > maximumBytes) {
    throw new Error(t("error.nativePackageEntryLarge", { name, limit: maximumBytes }));
  }
  const totalBytes = budget.totalBytes + bytes;
  if (!Number.isSafeInteger(totalBytes) || totalBytes > archiveLimits.maxUncompressedBytes) {
    throw new Error(t("error.nativePackageUncompressedLarge", { limit: archiveLimits.maxUncompressedBytes }));
  }

  budget.totalBytes = totalBytes;
  const entryCount = zip.names.size + 1;
  if (entryCount > MAX_NATIVE_PACKAGE_ENTRY_COUNT) {
    throw new Error(t("error.nativePackageFileCount", { count: entryCount, limit: MAX_NATIVE_PACKAGE_ENTRY_COUNT }));
  }
  await zip.add(name, data);
}

function packageFileBytes(data: NativePackageFileData): number {
  if (typeof data === "string") return utf8Encoder.encode(data).byteLength;
  return data instanceof Blob ? data.size : data.byteLength;
}

function jsonFile(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function safeAssetSegment(value: string, fallback: string, maximumLength: number): string {
  return (value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, maximumLength) || fallback);
}

function annotationAssetFileName(name: string, mimeType: string): string {
  const extension = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/webp" ? "webp" : "png";
  const stem = safeAssetSegment(name.replace(/\.(?:png|jpe?g|webp)$/i, ""), "asset", 72);
  return `${stem}.${extension}`;
}

function annotationAssetMatchesMime(bytes: Uint8Array, mimeType: string): boolean {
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

async function addAnnotationAssets(
  zip: StreamingArchiveWriter,
  budget: NativePackageBudget,
  map: MapDocument
): Promise<NativePackageAnnotationAsset[]> {
  const archived: NativePackageAnnotationAsset[] = [];
  for (let index = 0; index < map.annotationAssets.length; index += 1) {
    const asset: MapAnnotationAsset = map.annotationAssets[index]!;
    if (!SUPPORTED_ANNOTATION_MIME_TYPES.has(asset.mimeType)) {
      throw new Error(t("error.invalidImageType"));
    }
    if (!Number.isInteger(asset.width) || !Number.isInteger(asset.height)
      || asset.width < 1 || asset.width > 4096 || asset.height < 1 || asset.height > 4096) {
      throw new Error(t("error.imageDimensionRange", { max: 4096 }));
    }
    const safeId = safeAssetSegment(asset.id, "icon", 48);
    const safeName = annotationAssetFileName(asset.name, asset.mimeType);
    const file = `maps/${map.mapId}/assets/annotation-${index}-${safeId}-${safeName}`;
    const bytes = await readAssetBytes(asset);
    if (!annotationAssetMatchesMime(bytes, asset.mimeType)) {
      throw new Error(t("error.annotationAssetMimeMismatch", { name: asset.name }));
    }
    await addPackageFile(zip, budget, file, bytes);
    archived.push({
      id: asset.id,
      name: asset.name,
      mimeType: asset.mimeType,
      width: asset.width,
      height: asset.height,
      file
    });
  }
  return archived;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException(t("error.operationCanceled"), "AbortError");
}

function mapPhaseFraction(progress: RuntimeAssetProgress): number {
  const ratio = progress.total > 0 ? progress.completed / progress.total : 1;
  if (progress.phase === "background") return ratio * 0.72;
  if (progress.phase === "zones") return 0.72 + ratio * 0.26;
  return 0.98 + ratio * 0.02;
}

async function runtimeVisualsComplete(map: MapDocument, files: RuntimeAssetFile[]): Promise<boolean> {
  const invalid = (): never => { throw new Error(t("error.nativeVisualSourceInvalid")); };
  const names = new Set(files.map(file => file.name));
  if (names.size !== files.length) invalid();
  const backgroundPattern = new RegExp(`^map${map.mapId}_([1-9][0-9]*)(?:@2x)?\\.(webp|png)$`);
  const zonePattern = new RegExp(`^m${map.mapId}_zone([1-9][0-9]*)_([12])\\.(xml|webp|png)$`);
  const tileCount = Math.ceil(map.width / 500) * Math.ceil(map.height / 500);
  const maximumZone = Math.ceil(map.width / 1000) * Math.ceil(map.height / 1000);
  const backgroundIds = new Set<number>();
  const atlasIds = new Set<number>();
  let atlasCount = 0;
  for (const file of files) {
    const background = backgroundPattern.exec(file.name);
    if (background) {
      const id = Number(background[1]);
      if (id > tileCount || backgroundIds.has(id)) invalid();
      backgroundIds.add(id);
      continue;
    }
    if (file.name === `mapannotations${map.mapId}.xml` || file.name === `mapmeta${map.mapId}.xml`) continue;
    const zone = zonePattern.exec(file.name);
    if (!zone || Number(zone[1]) > maximumZone) invalid();
    const base = file.name.replace(/\.(xml|webp|png)$/, "");
    if (!names.has(`${base}.xml`) || !["webp", "png"].some(ext => names.has(`${base}.${ext}`))) invalid();
    if (zone![3] !== "xml") continue;
    const xml = typeof file.data === "string" ? file.data : file.data instanceof Blob
      ? new TextDecoder("utf-8", { fatal: true }).decode(await file.data.arrayBuffer())
      : new TextDecoder("utf-8", { fatal: true }).decode(file.data);
    const textureName = names.has(`${base}.webp`) ? `${base}.webp` : `${base}.png`;
    for (const id of parseNativeAtlasAreaIds(xml, textureName)) {
      if (!map.areas[id] || atlasIds.has(id)) invalid();
      atlasIds.add(id);
    }
    atlasCount += 1;
  }
  if (backgroundIds.size !== 0 && backgroundIds.size !== tileCount) invalid();
  
  if (atlasCount === 0) return false;
  const mapped = new Set(map.areaIds);
  if (Object.keys(map.areas).map(Number).some(id => !atlasIds.has(id) && (mapped.has(id) || !map.unmappedAreaIds?.includes(id)))) invalid();
  return backgroundIds.size === tileCount;
}

export function createNativeMapResourcePackage(
  project: MapProject,
  mapId: number,
  options: NativePackageOptions = {}
): Promise<Blob> {
  const map = project.maps.find((candidate) => candidate.mapId === mapId);
  if (!map) throw new Error(t("validation.missing-active-map"));
  return createNativePackage({
    ...project,
    activeMapId: map.mapId,
    maps: [map]
  }, options);
}

function nativeSourceForExport(map: MapDocument): ReturnType<typeof archiveNativeVisualSource> | undefined {
  if (!map.nativeVisuals) return undefined;
  const encoded = archiveNativeVisualSource(map.nativeVisuals);
  const path = `maps/${map.mapId}/native-visuals.json`;
  
  const fields = ["version", "editable", "mapId", "width", "height", "gridSize", "wrapX", "appearance", "appearanceAssetHashes", "bakedLabels", "bakedAnnotations", "areaIdsFile", "files", "rendererVersion", "artworkRepairVersion", "recovery"];
  const check = (source: typeof encoded.descriptor, path: string): void => {
    for (const key of Object.keys(source)) {
      if (!fields.includes(key)) throw new Error(t("error.nativeVisualMetadataUnsupported", { path: `${path}.${key}` }));
    }
    for (const [index, file] of source.files.entries()) {
      for (const key of Object.keys(file)) {
        if (key !== "name" && key !== "file") throw new Error(t("error.nativeVisualMetadataUnsupported", { path: `${path}.files[${index}].${key}` }));
      }
    }
    if (source.recovery) {
      for (const key of Object.keys(source.recovery)) {
        if (!["version", "appearance", "gridSha256", "sourceSha256", "files", "source"].includes(key))
          throw new Error(t("error.nativeVisualMetadataUnsupported", { path: `${path}.recovery.${key}` }));
      }
      check(source.recovery.source, `${path}.recovery.source`);
    }
  };
  check(encoded.descriptor, path);
  return encoded;
}

export async function createNativePackage(project: MapProject, options: NativePackageOptions = {}): Promise<Blob> {
  if (window.wc2Desktop?.openNativeExport && window.wc2Desktop.closeNativeExport) {
    return createBackgroundNativePackage(project, options);
  }
  const compatibilityError = await upgradeProjectGeometry(project);
  if (compatibilityError) throw new Error(compatibilityError);
  const issues = validateProject(project);
  if (hasValidationErrors(issues)) {
    throw new Error(issues.filter((issue) => issue.level === "error").map((issue) => t(issue.messageKey, issue.params)).join("\n"));
  }
  
  const retainedGeometry = new Map<MapDocument, NonNullable<ReturnType<typeof readExportGeometry>>>();
  project = { ...project, maps: project.maps.map(map => {
    const prepared = readExportGeometry(map);
    const normalized = separateLegacyMapAnchors(map);
    
    if (prepared) retainedGeometry.set(normalized, prepared);
    return normalized;
  }) };
  const nativeSources = new Map<number, ReturnType<typeof archiveNativeVisualSource>>();
  for (const map of project.maps) {
    const areaCount = Object.keys(map.areas).length;
    if (areaCount < 1 || areaCount > MAX_NATIVE_PACKAGE_AREA_COUNT) {
      throw new Error(t("error.nativePackageAreaCount", {
        id: map.mapId,
        count: areaCount,
        limit: MAX_NATIVE_PACKAGE_AREA_COUNT
      }));
    }
    const source = nativeSourceForExport(map);
    if (source) nativeSources.set(map.mapId, source);
    for (const kind of ["labels", "annotations"] as const) {
      assertKnownMapObjects(map[kind], kind, `maps/${map.mapId}/${kind}.json`, path => {
        throw new Error(t("error.nativeVisualMetadataUnsupported", { path }));
      });
    }
  }
  throwIfAborted(options.signal);
  const zip = new StreamingArchiveWriter(MAX_NATIVE_PACKAGE_BYTES, options.signal, options.writeChunk);
  const budget: NativePackageBudget = { totalBytes: 0 };
  const maps = [...project.maps].sort((left, right) => left.mapId - right.mapId);
  const manifest: NativePackageManifest = {
    format: "wc2-map-package",
    version: 4,
    createdAt: new Date().toISOString(),
    mapIds: maps.map((map) => map.mapId),
    contentScope: "map-only",
    mapCoreComplete: true,
    runtimeTextures: "remake-webp-fallback",
    tiledExport: true,
    maps: []
  };
  await addPackageFile(zip, budget, "maplist.xml", serializeMapList({ maps }));
  const defaultTextureSource = publicAssetUrl(ORIGINAL_AREA_TEXTURE_PATH);
  const mapCount = maps.length;
  for (let mapIndex = 0; mapIndex < mapCount; mapIndex += 1) {
    throwIfAborted(options.signal);
    const map = maps[mapIndex]!;
    
    const editorSource = await createEditorSource(project, map, options.signal);
    const typeTokens = sourceAreaTypeTokens(map);
    const native = exportNativeMap(map, true);
    const annotationAssets = await addAnnotationAssets(zip, budget, map);
    let runtimeBytes = 0;
    let runtimePhase = "";
    let lastRecoveryCount = 0;
    let runtimeFraction = 0;
    let publishedPhase = "";
    let nextProgressAt = 0;
    writeDesktopLog("info", "export.map_started", "Preparing map export", {
      mapId: map.mapId, width: map.width, height: map.height,
      areaCount: Object.keys(map.areas).length, retainedGeometry: retainedGeometry.has(map)
    });
    const includeBakedSource = !map.nativeVisuals && map.width * map.height <= SOURCE_MAP_PIXEL_LIMIT;
    const retainedCandidate = !map.nativeVisuals && !options.backgroundTextureSize ? await readRetainedRuntimeExport(map) : null;
    const retainedRuntime = retainedCandidate && (!includeBakedSource || retainedCandidate.bakedMap) ? retainedCandidate : null;
    writeDesktopLog('info', 'export.runtime_reuse', 'Verified runtime resource reuse', { mapId: map.mapId, retained: !!retainedRuntime });
    const painter = map.nativeVisuals || retainedRuntime ? undefined : await createNativeExportPainter(map, retainedGeometry.get(map));
    const artwork = map.nativeVisuals ? new NativeArtworkWorkerClient() : undefined;
    const renderSignal = options.signal ?? new AbortController().signal;
    const refreshNativeSource = Boolean(map.nativeVisuals && (needsNativeBoundaryUpgrade(map.nativeVisuals) || nativeArtworkHasEdits(map)));
    const refreshedVisualNames: string[] = [];
    const refreshedFileHashes: Record<string, string> = {};
    const visualHashes: Record<string, string> = {};
    const overviewAssets: string[] = [];
    const generateRuntime = (runtimeOptions: RuntimeAssetOptions) => retainedRuntime
      ? writeRetainedRuntimeExport(retainedRuntime, runtimeOptions)
      : createRuntimeAssets(map, map.areaTexture?.dataUrl ?? defaultTextureSource, runtimeOptions);
    const runtime = await generateRuntime({
      ...(artwork ? { nativeArtworkRenderer: {
        render: (snapshot: MapDocument, index: number, edge: number, _signal: AbortSignal | undefined,
          geometry: Parameters<NativeArtworkWorkerClient['render']>[5]) => artwork.render(snapshot, index, edge, null, renderSignal, geometry),
        setMemoryBudget: (cacheBytes: number, workingBytes: number) => artwork.setMemoryBudget(cacheBytes, workingBytes)
      } } : {}),
      ...(options.backgroundTextureSize ? { backgroundTextureSize: options.backgroundTextureSize } : {}),
      reclaimMemory: async (pressure) => {
        const before = await readExportMemory();
        
        
        if (pressure) {
          options.onMemoryPressure?.();
          painter?.releaseMemory?.();
        }
        const reclaim = window.wc2Desktop?.reclaimExportMemory;
        try {
          if (!reclaim) throw new Error("Desktop memory reclamation is unavailable");
          await reclaim(pressure);
        } catch (error) {
          writeDesktopLog("error", "export.memory_reclaim_failed", "Export memory reclamation failed", {
            mapId: map.mapId, error: error instanceof Error ? error.message : String(error)
          });
          throw new Error(t("error.exportMemoryReclaimFailed"));
        }
        const after = await readExportMemory();
        writeDesktopLog("info", "export.memory_reclaimed", "Export memory reclamation completed", {
          mapId: map.mapId, pressure, before, after
        });
      },
      onDiagnostics: (diagnostics) => writeDesktopLog("info", "export.scheduler", "Export concurrency decision", {
        mapId: map.mapId, ...diagnostics
      }),
      readMemory: async () => {
        const sample = await readExportMemory();
        const spare = sample ? Math.max(0, sample.systemFreeBytes - Math.max(1024 ** 3, sample.systemTotalBytes * 0.1)) : 0;
        painter?.setCacheBudget?.(Math.min(256 * 1024 * 1024, spare * 0.05));
        return sample;
      },
      ...(painter ? { mapPainter: painter } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      includeBakedSource,
      retainFileData: includeBakedSource,
      onOverview: async (image) => {
        const path = `maps/${map.mapId}/assets/minimap-overview.webp`;
        await addPackageFile(zip, budget, path, image);
        overviewAssets.push(path);
      },
      onFile: async (file) => {
        const bytes = packageFileBytes(file.data);
        if (bytes > MAX_NATIVE_PACKAGE_ENTRY_BYTES) {
          throw new Error(t("error.nativePackageEntryLarge", { name: file.name, limit: MAX_NATIVE_PACKAGE_ENTRY_BYTES }));
        }
        runtimeBytes += bytes;
        if (isEditorSourceVisual(file.name)) {
          visualHashes[editorSourceVisualKey(file.name, map.mapId)] = await editorSourceVisualDigest(file.name, file.data, map.mapId);
        }
        await addRuntimeFile(zip, budget, file);
        if (refreshNativeSource) {
          refreshedFileHashes[file.name] = await nativeArtworkFileDigest(file.data);
          const path = `maps/${map.mapId}/native-source/${refreshedVisualNames.length}.bin`;
          await addPackageFile(zip, budget, path, file.data);
          refreshedVisualNames.push(file.name);
        }
      },
      onProgress: (progress) => {
        if ((progress.recoveryCount ?? 0) > lastRecoveryCount) {
          lastRecoveryCount = progress.recoveryCount!;
          writeDesktopLog("warn", "export.encoder_recovered", "Retrying failed export tile at lower concurrency", {
            mapId: map.mapId, concurrency: progress.concurrency,
            recoveryCount: lastRecoveryCount, error: progress.recoveryError
          });
        }
        if (runtimePhase !== progress.phase || progress.completed === progress.total || progress.completed % 32 === 0) {
          runtimePhase = progress.phase;
          writeDesktopLog("info", "export.progress", "Export resource progress", {
            mapId: map.mapId, phase: progress.phase, completed: progress.completed,
            total: progress.total, runtimeBytes, concurrency: progress.concurrency,
            terrainCache: painter?.cacheStats?.(),
            scheduler: progress.scheduler, renderMs: progress.renderMs
          });
        }
        const mapFraction = mapPhaseFraction(progress);
        runtimeFraction = mapFraction;
        const now = performance.now();
        
        
        if (publishedPhase !== progress.phase || progress.completed === progress.total || now >= nextProgressAt) {
          publishedPhase = progress.phase;
          nextProgressAt = now + 100;
          options.onProgress?.({
            percent: ((mapIndex + mapFraction) / mapCount) * 90,
            message: t("operation.mapProgress", { id: map.mapId, message: progress.message }),
            mapId: map.mapId
          });
        }
      }
      }).finally(() => { painter?.dispose(); artwork?.dispose(); });
    const visualsComplete = await runtimeVisualsComplete(map, runtime.files);
    for (const file of native.files) await addNativeFile(zip, budget, file);
    const metadataFiles = [
      `maps/${map.mapId}/areas.json`,
      `maps/${map.mapId}/adjacency.json`,
      `maps/${map.mapId}/labels.json`,
      `maps/${map.mapId}/annotations.json`,
      `maps/${map.mapId}/annotation-assets.json`,
      `maps/${map.mapId}/label-groups.json`,
      `maps/${map.mapId}/annotation-groups.json`
    ];
    
    await addPackageFile(zip, budget, metadataFiles[0]!, jsonFile(Object.values(map.areas).map(({ multipartTerritory: _multipart, sourceAreaIds: _origins, sourceXmlIds: _xmlOrigins, economyEdited: _edits, resourceYields: _resources, resourceEdits: _resourceEdits, ...area }) => area)), MAX_NATIVE_PACKAGE_METADATA_BYTES);
    await addPackageFile(zip, budget, metadataFiles[1]!, jsonFile({ adjacency: map.adjacency, blockedEdges: map.blockedEdges, oneWayEdges: map.oneWayEdges ?? [] }), MAX_NATIVE_PACKAGE_METADATA_BYTES);
    await addPackageFile(zip, budget, metadataFiles[2]!, jsonFile(map.labels), MAX_NATIVE_PACKAGE_METADATA_BYTES);
    await addPackageFile(zip, budget, metadataFiles[3]!, jsonFile(map.annotations), MAX_NATIVE_PACKAGE_METADATA_BYTES);
    await addPackageFile(zip, budget, metadataFiles[4]!, jsonFile(annotationAssets), MAX_NATIVE_PACKAGE_METADATA_BYTES);
    await addPackageFile(zip, budget, metadataFiles[5]!, jsonFile(map.labelGroups), MAX_NATIVE_PACKAGE_METADATA_BYTES);
    await addPackageFile(zip, budget, metadataFiles[6]!, jsonFile(map.annotationGroups), MAX_NATIVE_PACKAGE_METADATA_BYTES);
    const roundtrip = exportMapRoundtrip(map);
    if (roundtrip) {
      const path = `maps/${map.mapId}/roundtrip.json`;
      metadataFiles.push(path);
      await addPackageFile(zip, budget, path, JSON.stringify(roundtrip), 16 * 1024 * 1024);
    }
    const nativeVisualAssets: string[] = [];
    const { areaTexture: _landTexture, oceanTexture: _oceanTexture, ...bakedMap } = map;
    const refreshedSource = refreshNativeSource
      ? captureNativeVisualSource({ ...bakedMap,
        visualLayers: map.visualLayers.filter(layer => layer.kind === "map") },
        refreshedVisualNames.map(name => ({ name, data: new Uint8Array() }))) : undefined;
    if (refreshedSource) {
      const { recovery: _olderRecovery, ...original } = map.nativeVisuals!;
      refreshedSource.rendererVersion = NATIVE_ARTWORK_RENDERER_VERSION;
      refreshedSource.recovery = { version: 1, appearance: refreshedSource.appearance,
        gridSha256: await nativeArtworkGridDigest(refreshedSource), sourceSha256: await nativeArtworkSourceDigest(original),
        files: refreshedFileHashes, source: original };
    }
    const encoded = refreshedSource ? archiveNativeVisualSource(refreshedSource) : nativeSources.get(map.mapId);
    if (encoded) {
      const metadataPath = `maps/${map.mapId}/native-visuals.json`;
      metadataFiles.push(metadataPath);
      await addPackageFile(zip, budget, metadataPath, jsonFile(encoded.descriptor), MAX_NATIVE_PACKAGE_METADATA_BYTES);
      for (const file of encoded.files) {
        const path = `maps/${map.mapId}/${file.name}`;
        nativeVisualAssets.push(path);
        if (!refreshNativeSource || file.name === encoded.descriptor.areaIdsFile || file.name.startsWith('native-source/recovery/')) {
          await addPackageFile(zip, budget, path, file.data);
        }
      }
    }
    const source = runtime.bakedMap ? `sources/map${map.mapId}.png` : undefined;
    if (source && runtime.bakedMap) await addPackageFile(zip, budget, source, runtime.bakedMap);
    const editorProjectPath = `maps/${map.mapId}/editor-project.wc2map`;
    const editorBaselinePath = `maps/${map.mapId}/editor-project.json`;
    await addPackageFile(zip, budget, editorProjectPath, editorSource, MAX_NATIVE_PACKAGE_BYTES);
    await addPackageFile(zip, budget, editorBaselinePath, jsonFile({ version: 1, rendererVersion: NATIVE_ARTWORK_RENDERER_VERSION,
      geometry: await editorSourceGeometry(map), visuals: visualHashes }));
    metadataFiles.push(editorBaselinePath);
    manifest.maps.push({
      mapId: map.mapId,
      name: map.name,
      width: map.width,
      height: map.height,
      gridSize: map.gridSize,
      areaCount: native.areaCount,
      sourceMapIncluded: source !== undefined,
      compatibility: {
        wrapX: map.wrapX,
        ...(Object.keys(typeTokens).length ? { sourceAreaTypeTokens: typeTokens } : {}),
        ...(map.unmappedAreaIds?.length ? { unmappedAreaIds: map.unmappedAreaIds.filter(id => !map.areaIds.includes(id)) } : {}),
        runtimeVisualsMode: "zone-webp",
        runtimeVisualsComplete: visualsComplete
      },
      files: {
        native: native.files.map((file) => file.name),
        runtime: runtime.files.map((file) => file.name),
        metadata: metadataFiles,
        editorAssets: [...annotationAssets.map((asset) => asset.file), ...nativeVisualAssets, editorProjectPath, ...overviewAssets],
        ...(source ? { source } : {})
      }
    });
  }
  throwIfAborted(options.signal);
  await addPackageFile(zip, budget, "manifest.json", jsonFile(manifest));
  options.onProgress?.({ percent: 90, message: t("operation.compressing") });
  const archive = await zip.finish();
  options.onProgress?.({ percent: 100, message: t("operation.compressing") });
  if (archive.size > MAX_NATIVE_PACKAGE_BYTES) {
    throw new Error(t("error.nativePackageArchiveLarge", { limit: MAX_NATIVE_PACKAGE_BYTES }));
  }
  return archive;
}
