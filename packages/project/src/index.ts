import JSZip, { type JSZipObject } from "jszip";
import { StreamingArchiveWriter, type ArchiveChunkWriter } from "./streaming-archive";
import { verifyZipEntries } from "./archive-integrity";
export { StreamingArchiveWriter, type ArchiveChunkWriter } from "./streaming-archive";
export { readVerifiedZipEntry, verifyZipEntries } from "./archive-integrity";
import {
  PROJECT_FORMAT_VERSION,
  MAX_PROJECT_MAPS,
  cloneProject,
  type MapDocument,
  type MapVisualLayer,
  type MapProject,
  type SourceAsset
} from "@wc2/domain";
import { t } from "@wc2/i18n";
import { hasValidationErrors, validateProject } from "@wc2/validation";
import { archiveAsset, restoreAsset } from "./assets";
import { PROJECT_ARCHIVE_LIMITS, mapEntryByteLimit, safeArchivePath } from "./limits";
import { parseArchivedProject } from "./schema";
import { archiveGeometry, restoreArchiveGeometry, shouldPackGeometry } from './geometry-storage';
import { archiveNativeVisualSource, restoreNativeVisualSource, nativeVisualSourceEntryNames } from "./native-visuals";
import { bindNativeAppearanceAssets } from './native-appearance-assets';
import type { ArchivedAnnotationAsset, ArchivedAsset, ArchivedMap, ArchivedProject, ArchivedVisualLayer } from "./types";

export { PROJECT_ARCHIVE_LIMITS, mapEntryByteLimit } from "./limits";
export { assertKnownMapObjects, parseMapContentLayer } from "./schema";
export { archiveNativeVisualSource, restoreNativeVisualSource, isNativeVisualFileName } from "./native-visuals";
export { normalizeProjectImageMimeType, parseDataUrl, readAssetBytes } from "./assets";
export { bindNativeAppearanceAssets } from './native-appearance-assets';
export { NATIVE_ARTWORK_RENDERER_VERSION, needsNativeArtworkRecovery, nativeArtworkGridDigest,
  nativeArtworkFileDigest, nativeArtworkSourceDigest, verifyNativeArtworkRecovery } from './native-artwork-recovery';
export { releaseProjectAssetUrls, releaseMapAssetUrls } from './asset-urls';
export { createEditorSource, restoreEditorSource, editorSourceGeometry, editorSourceVisualKey,
  editorSourceVisualDigest, isEditorSourceVisual, type EditorSourceBaseline } from "./editor-source";

interface ZipDataInfo {
  uncompressedSize?: number;
}

function encodeInt16(values: Int16Array): Uint8Array {
  return new Uint8Array(values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength));
}

function decodeInt16(bytes: Uint8Array): Int16Array {
  if (bytes.byteLength % 2 !== 0) throw new Error(t("error.projectMarkLength"));
  const copy = bytes.slice();
  return new Int16Array(copy.buffer);
}

function declaredSize(entry: Pick<JSZipObject, "name" | "dir">): number | undefined {
  return (entry as JSZipObject & { _data?: ZipDataInfo })._data?.uncompressedSize;
}

const MAX_NATIVE_SOURCE_ENTRIES = 50_000;

function nativeSourceEntryNames(maps: readonly ArchivedMap[]): Set<string> {
  const names = new Set<string>();
  for (const map of maps) {
    if (!map.nativeVisuals) continue;
    for (const name of nativeVisualSourceEntryNames(map.nativeVisuals)) {
      names.add(`maps/${map.mapId}/${name}`);
    }
  }
  return names;
}

function mapAssetEntryNames(map: ArchivedMap, ownedOnly = true): Set<string> {
  const assets = [map.background, map.sourceMask, map.sourceColorGrid, map.areaTexture, map.oceanTexture,
    ...(map.textureLibrary ?? []), ...map.annotationAssets,
    ...map.visualLayers.flatMap(layer => layer.kind === "image" ? [layer.asset] : [])];
  return new Set([map.areaIdsFile, ...(map.legacyPackage?.files.map(file => file.file) ?? []), ...assets.flatMap(asset => asset ? [asset.file] : [])]
    .filter(name => !ownedOnly || name.startsWith(`maps/${map.mapId}/`)));
}

function validateZipEntries(zip: JSZip | StreamingArchiveWriter, maps: readonly ArchivedMap[] | null): void {
  const entries = zip instanceof StreamingArchiveWriter ? zip.entries : Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length > PROJECT_ARCHIVE_LIMITS.maxEntries) {
    throw new Error(t("error.projectEntryCount"));
  }
  if (maps) {
    const nativeFiles = nativeSourceEntryNames(maps);
    const nativeCount = entries.filter(entry => nativeFiles.has(entry.name)).length;
    const ordinary = entries.filter(entry => !nativeFiles.has(entry.name));
    const groups = maps.map(map => mapAssetEntryNames(map));
    const referenced = new Set(groups.flatMap(group => [...group]));
    const unassignedCount = ordinary.filter(entry => !referenced.has(entry.name)).length;
    const largestMapCount = Math.max(0, ...groups.map(group => ordinary.filter(entry => group.has(entry.name)).length));
    
    if (nativeCount > MAX_NATIVE_SOURCE_ENTRIES || unassignedCount + largestMapCount > PROJECT_ARCHIVE_LIMITS.maxEntries) {
      throw new Error(t("error.projectEntryCount"));
    }
  }
  let total = 0;
  for (const entry of entries) {
    safeArchivePath(entry.name);
    total += declaredSize(entry) ?? 0;
    if (total > PROJECT_ARCHIVE_LIMITS.maxTotalUncompressedBytes) throw new Error(t("error.projectExtractedSize"));
  }
}

export async function createProjectArchive(project: MapProject, options: { signal?: AbortSignal; writeChunk?: ArchiveChunkWriter; preserveTimestamps?: boolean } = {}): Promise<Blob> {
  const issues = validateProject(project);
  if (hasValidationErrors(issues)) throw new Error(issues.filter((issue) => issue.level === "error").map((issue) => t(issue.messageKey, issue.params)).join("\n"));
  const zip = new StreamingArchiveWriter(PROJECT_ARCHIVE_LIMITS.maxArchiveBytes, options.signal, options.writeChunk,
    options.preserveTimestamps ? new Date('1980-01-01T00:00:00Z') : undefined);
  const archivedMaps: ArchivedMap[] = [];
  for (const map of project.maps) {
    const areaIdsFile = safeArchivePath(`maps/${map.mapId}/area-ids.bin`);
    await zip.add(areaIdsFile, encodeInt16(map.areaIds));
    const {
      areaIds: _areaIds,
      background,
      sourceMask,
      sourceColorGrid,
      areaTexture,
      oceanTexture,
      textureLibrary,
      annotationAssets,
      visualLayers,
      nativeVisuals,
      legacyPackage,
      ...metadata
    } = map;
    const archivedAnnotationAssets: ArchivedAnnotationAsset[] = [];
    for (const annotationAsset of annotationAssets) {
      const safeId = annotationAsset.id.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 80) || "icon";
      const reference = await archiveAsset(zip, map.mapId, `annotation-${safeId}`, annotationAsset);
      archivedAnnotationAssets.push({
        ...reference,
        id: annotationAsset.id,
        name: reference.name,
        mimeType: reference.mimeType,
        width: annotationAsset.width,
        height: annotationAsset.height,
        file: reference.file
      });
    }
    const archivedVisualLayers: ArchivedVisualLayer[] = [];
    for (let index = 0; index < visualLayers.length; index += 1) {
      const layer = visualLayers[index]!;
      if (layer.kind !== "image") {
        archivedVisualLayers.push(layer);
        continue;
      }
      const safeId = layer.id.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 64) || "image";
      const reference = await archiveAsset(zip, map.mapId, `layer-${index}-${safeId}`, layer.asset);
      archivedVisualLayers.push({ ...layer, asset: reference });
    }
    const archivedTextureLibrary = [];
    for (let index = 0; index < (textureLibrary ?? []).length; index += 1) {
      const entry = textureLibrary![index]!;
      const safeId = entry.id.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 64) || "texture";
      const reference = await archiveAsset(zip, map.mapId, `texture-${index}-${safeId}`, entry);
      archivedTextureLibrary.push({
        ...reference,
        id: entry.id,
        kind: entry.kind,
        enabled: entry.enabled
      });
    }
    const archived: ArchivedMap = {
      ...metadata,
      areaIdsFile,
      annotationAssets: archivedAnnotationAssets,
      visualLayers: archivedVisualLayers,
      ...(archivedTextureLibrary.length ? { textureLibrary: archivedTextureLibrary } : {})
    };
    if (nativeVisuals) {
      const encoded = archiveNativeVisualSource(await bindNativeAppearanceAssets(map, nativeVisuals));
      archived.nativeVisuals = encoded.descriptor;
      for (const file of encoded.files) await zip.add(`maps/${map.mapId}/${file.name}`, file.data);
    }
    if (legacyPackage) {
      archived.legacyPackage = { version: legacyPackage.version, files: [] };
      for (const [index, source] of legacyPackage.files.entries()) {
        const file = `maps/${map.mapId}/legacy-source/${index}.bin`;
        await zip.add(file, source.data);
        archived.legacyPackage.files.push({ name: safeArchivePath(source.name), file });
      }
    }
    if (background) {
      const matchingLayerIndex = visualLayers.findIndex((layer) => layer.kind === "image" && layer.asset.dataUrl === background.dataUrl);
      const matchingLayer = matchingLayerIndex >= 0 ? archivedVisualLayers[matchingLayerIndex] : undefined;
      archived.background = matchingLayer?.kind === "image"
        ? matchingLayer.asset
        : await archiveAsset(zip, map.mapId, "background", background);
    }
    if (sourceMask) archived.sourceMask = await archiveAsset(zip, map.mapId, "source-mask", sourceMask);
    if (sourceColorGrid) archived.sourceColorGrid = await archiveAsset(zip, map.mapId, "source-color-grid", sourceColorGrid);
    if (areaTexture) archived.areaTexture = await archiveAsset(zip, map.mapId, "area-texture", areaTexture);
    if (oceanTexture) archived.oceanTexture = await archiveAsset(zip, map.mapId, "ocean-texture", oceanTexture);
    archivedMaps.push(archived);
  }
  const archivedProject: ArchivedProject = {
    ...project,
    formatVersion: PROJECT_FORMAT_VERSION,
    updatedAt: options.preserveTimestamps ? project.updatedAt : new Date().toISOString(),
    maps: archivedMaps
  };
  delete archivedProject.retainedArchiveFiles;
  const packGeometry = shouldPackGeometry(archivedProject);
  const storedMaps: unknown[] = [];
  for (const map of archivedMaps) storedMaps.push(await archiveGeometry(map, zip, packGeometry));
  const projectJson = `${JSON.stringify({ ...archivedProject, maps: storedMaps })}\n`;
  if (new TextEncoder().encode(projectJson).byteLength > PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes) throw new Error(t("error.projectMetadataSize"));
  await zip.add("project.json", projectJson);
  for (const entry of project.retainedArchiveFiles ?? []) {
    const name = safeArchivePath(entry.name);
    if (zip.entries.some(known => known.name === name)) throw new Error(`保留的扩展资源与当前资源路径冲突：${name}`);
    if (!(entry.data instanceof Uint8Array) || entry.data.byteLength > mapEntryByteLimit(name)) {
      throw new Error(t('error.projectAssetLarge', { name }));
    }
    await zip.add(name, entry.data);
  }
  validateZipEntries(zip, archivedMaps);
  return zip.finish();
}

export async function readProjectArchive(input: ArrayBuffer | Uint8Array): Promise<MapProject> {
  if (input.byteLength > PROJECT_ARCHIVE_LIMITS.maxArchiveBytes) throw new Error(t("error.projectTooLarge"));
  const zip = await JSZip.loadAsync(input, { createFolders: false });
  validateZipEntries(zip, null);
  
  
  const verifiedNative = await verifyZipEntries(zip, mapEntryByteLimit, PROJECT_ARCHIVE_LIMITS.maxTotalUncompressedBytes,
    { maximumBytes: 64 * 1024 * 1024, include: name => /^maps\/[0-9]+\/native-source\//.test(name) });
  const projectEntry = zip.file("project.json");
  if (!projectEntry) throw new Error(t("error.projectJsonMissing"));
  if ((declaredSize(projectEntry) ?? 0) > PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes) throw new Error(t("error.projectJsonLarge"));
  const projectText = await projectEntry.async("text");
  if (new TextEncoder().encode(projectText).byteLength > PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes) throw new Error(t("error.projectJsonLarge"));
  const parsed: unknown = JSON.parse(projectText);
  const geometryFiles = await restoreArchiveGeometry(parsed, zip);
  const archived = parseArchivedProject(parsed);
  validateZipEntries(zip, archived.maps);
  const referenced = new Set(["project.json", ...geometryFiles, ...nativeSourceEntryNames(archived.maps),
    ...archived.maps.flatMap(map => [...mapAssetEntryNames(map, false)])]);
  const retainedArchiveFiles: NonNullable<MapProject['retainedArchiveFiles']> = [];
  for (const entry of Object.values(zip.files)) if (!entry.dir && !referenced.has(entry.name)) {
    retainedArchiveFiles.push({ name: safeArchivePath(entry.name), data: await entry.async('uint8array') });
  }
  const maps: MapDocument[] = [];
  const restoredAssets = new Map<string, Promise<SourceAsset | undefined>>();
  const restore = (asset: ArchivedAsset | undefined): Promise<SourceAsset | undefined> => {
    if (!asset) return Promise.resolve(undefined);
    let pending = restoredAssets.get(asset.file);
    if (!pending) {
      pending = restoreAsset(zip, asset);
      restoredAssets.set(asset.file, pending);
    }
    return pending.then(restored => {
      if (!restored) return undefined;
      const { file: _file, ...metadata } = asset;
      return { ...metadata, dataUrl: restored.dataUrl, ...(restored.blob ? { blob: restored.blob } : {}), name: asset.name,
        ...(asset.bounds ? { bounds: { ...asset.bounds } } : {}),
        ...(asset.textureSampling ? { textureSampling: asset.textureSampling } : {}) };
    });
  };
  for (const archivedMap of archived.maps) {
    const markEntry = zip.file(archivedMap.areaIdsFile);
    if (!markEntry) throw new Error(t("error.projectMapMarksMissing", { id: archivedMap.mapId }));
    const {
      areaIdsFile: _areaIdsFile,
      background,
      sourceMask,
      sourceColorGrid,
      areaTexture,
      oceanTexture,
      textureLibrary,
      annotationAssets,
      visualLayers,
      nativeVisuals,
      legacyPackage,
      ...metadata
    } = archivedMap;
    const areaIds = decodeInt16(await markEntry.async("uint8array"));
    const expectedCells = (metadata.width / metadata.gridSize) * (metadata.height / metadata.gridSize);
    if (areaIds.length !== expectedCells) throw new Error(t("error.projectMapMarkMismatch", { id: metadata.mapId }));
    const restoredMap: MapDocument = { ...metadata, areaIds, annotationAssets: [], visualLayers: [] };
    if (legacyPackage) {
      restoredMap.legacyPackage = { version: legacyPackage.version, files: [] };
      for (const source of legacyPackage.files) {
        const entry = zip.file(source.file);
        if (!entry) throw new Error(t("error.projectAssetMissing", { file: source.file }));
        restoredMap.legacyPackage.files.push({ name: source.name, data: await entry.async("uint8array") });
      }
    }
    if (nativeVisuals) {
      const files = new Map<string, Uint8Array>();
      for (const relative of nativeVisualSourceEntryNames(nativeVisuals)) {
        const file = zip.file(`maps/${metadata.mapId}/${relative}`);
        if (!file || (declaredSize(file) ?? 0) > mapEntryByteLimit(relative)) throw new Error(t("error.nativeVisualSourceInvalid"));
        const bytes = verifiedNative.get(file.name) ?? await file.async("uint8array");
        verifiedNative.delete(file.name);
        files.set(relative, bytes);
      }
      restoredMap.nativeVisuals = restoreNativeVisualSource(nativeVisuals, path => files.get(path)!);
    }
    const restoredVisualLayers: MapVisualLayer[] = [];
    for (const layer of visualLayers) {
      if (layer.kind !== "image") {
        restoredVisualLayers.push(structuredClone(layer));
        continue;
      }
      const restored = await restore(layer.asset);
      if (restored) restoredVisualLayers.push({ ...layer, asset: restored });
    }
    restoredMap.visualLayers = restoredVisualLayers;
    const restoredBackground = await restore(background);
    const restoredSourceMask = await restore(sourceMask);
    const restoredSourceColorGrid = await restore(sourceColorGrid);
    const restoredAreaTexture = await restore(areaTexture);
    const restoredOceanTexture = await restore(oceanTexture);
    const primaryImageLayer = restoredVisualLayers.find((layer) => layer.kind === "image");
    if (restoredBackground) restoredMap.background = restoredBackground;
    else if (primaryImageLayer?.kind === "image") restoredMap.background = { ...primaryImageLayer.asset };
    if (restoredSourceMask) restoredMap.sourceMask = restoredSourceMask;
    if (restoredSourceColorGrid) restoredMap.sourceColorGrid = restoredSourceColorGrid;
    if (restoredAreaTexture) restoredMap.areaTexture = restoredAreaTexture;
    if (restoredOceanTexture) restoredMap.oceanTexture = restoredOceanTexture;
    if (textureLibrary?.length) {
      restoredMap.textureLibrary = [];
      for (const entry of textureLibrary) {
        const restored = await restore(entry);
        if (restored) restoredMap.textureLibrary.push({
          ...restored,
          id: entry.id,
          kind: entry.kind,
          enabled: entry.enabled
        });
      }
    }
    for (const annotationAsset of annotationAssets) {
      const restored = await restore(annotationAsset);
      if (!restored) continue;
      restoredMap.annotationAssets.push({
        ...restored,
        id: annotationAsset.id,
        width: annotationAsset.width,
        height: annotationAsset.height
      });
    }
    if (restoredMap.nativeVisuals?.appearanceAssetHashes) {
      restoredMap.nativeVisuals = await bindNativeAppearanceAssets(restoredMap, restoredMap.nativeVisuals);
    }
    maps.push(restoredMap);
  }
  const project = cloneProject({ ...archived, maps, ...(retainedArchiveFiles.length ? { retainedArchiveFiles } : {}) });
  const issues = validateProject(project);
  if (hasValidationErrors(issues)) throw new Error(issues.filter((issue) => issue.level === "error").map((issue) => t(issue.messageKey, issue.params)).join("\n"));
  return project;
}

export function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export { readRetainedRuntimeExport, retainRuntimeExportAsset, releaseRetainedRuntimeExports, type RetainedRuntimeExport } from './runtime-export-cache';
