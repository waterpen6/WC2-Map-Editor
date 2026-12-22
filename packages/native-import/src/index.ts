import { captureNativeVisualSource, cloneMapState, createProject, initializeMapRoundtrip } from "@wc2/domain";
import { archiveNativeVisualSource } from "@wc2/project";
import { applyNativeMapMetadataXml, importNativeMap, parseMapList, restoreSourceAreaTypeTokens } from "@wc2/wc2-codec";
import { t } from "@wc2/i18n";
import { readZipFiles } from "./archive";
import { indexNativeFiles } from "./file-index";
import { readEditorSidecar } from "./editor-sidecar";
import { applyNativePackageMetadata, readNativePackageMetadata, restoreNativePackageEditorSource } from "./package-metadata";
import {
  DEFAULT_NATIVE_IMPORT_LIMITS,
  nativeEntryByteLimit,
  type NamedNativeFile,
  type NativeImportLimits,
  type NativePackageImport
} from "./types";

export * from "./types";

const textDecoder = new TextDecoder("utf-8", { fatal: false });

function errorReason(error: unknown): string {
  const value = error instanceof Error ? error.message : String(error);
  return value.trim() || t("error.unknownReason");
}

function mimeType(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "image/png";
}

function toDataUrl(bytes: Uint8Array, type: string): string {
  let binary = "";
  const chunkSize = 32768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${type};base64,${btoa(binary)}`;
}

function imageAsset(bytes: Uint8Array, name: string) {
  const type = mimeType(name);
  if (typeof document !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = new Blob([bytes.slice()], { type });
    return { name, mimeType: type, dataUrl: URL.createObjectURL(blob), blob };
  }
  return { name, mimeType: type, dataUrl: toDataUrl(bytes, type) };
}

export async function readNativeFileSet(
  files: NamedNativeFile[],
  projectName = t("common.importedNativeProject"),
  limits: NativeImportLimits = DEFAULT_NATIVE_IMPORT_LIMITS
): Promise<NativePackageImport> {
  if (files.length === 0) throw new Error(t("error.nativeNoFiles"));
  if (files.length > limits.maxEntries) throw new Error(t("error.nativeFileCount", { count: limits.maxEntries }));
  let totalBytes = 0;
  for (const file of files) {
    if (file.data.byteLength > nativeEntryByteLimit(file.name, limits)) throw new Error(t("error.nativeFileLarge", { name: file.name }));
    totalBytes += file.data.byteLength;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > limits.maxUncompressedBytes) {
      throw new Error(t("error.nativePackageUncompressedLarge", { limit: limits.maxUncompressedBytes }));
    }
  }
  const indexed = indexNativeFiles(files);
  const packageMetadata = readNativePackageMetadata(files);
  if (indexed.groups.length === 0) throw new Error(t("error.nativeFilesMissing"));
  if (indexed.groups.length > limits.maxMaps) throw new Error(t("error.nativeMapCount", { count: limits.maxMaps }));
  if (packageMetadata
    && (packageMetadata.mapIds.length !== indexed.groups.length
      || packageMetadata.mapIds.some((id) => !indexed.groups.some((group) => group.mapId === id)))) {
    throw new Error(t("error.nativePackageManifestInvalid"));
  }
  let names = new Map<number, string>();
  if (indexed.mapList) {
    try {
      names = parseMapList(textDecoder.decode(indexed.mapList.data));
    } catch (error) {
      throw new Error(t("error.nativeMapListInvalid", { reason: errorReason(error) }));
    }
  }
  if (packageMetadata
    && (names.size !== packageMetadata.mapIds.length
      || packageMetadata.maps.some((map) => names.get(map.mapId) !== map.name))) {
    throw new Error(t("error.nativePackageManifestInvalid"));
  }
  const maps = [];
  const warnings: string[] = [];

  for (const group of indexed.groups) {
    if (!group.areaData || !group.areaMark) {
      if (packageMetadata) {
        const missing = [
          !group.areaData ? `area${group.mapId}.bin` : "",
          !group.areaMark ? `areamark${group.mapId}.raw` : ""
        ].filter(Boolean).join(", ");
        throw new Error(t("error.nativeMapCoreMissing", { id: group.mapId, files: missing }));
      }
      warnings.push(t("warning.nativeMapSkipped", { id: group.mapId }));
      continue;
    }
    try {
      const imported = importNativeMap({
        mapId: group.mapId,
        name: names.get(group.mapId) ?? t("common.mapPrefix", { id: group.mapId }),
        areaData: group.areaData.data,
        areaMark: group.areaMark.data,
        ...(group.adjacency ? { adjacency: group.adjacency.data } : {}),
        ...(group.economy ? { economyXml: textDecoder.decode(group.economy.data) } : {}),
        ...(packageMetadata ? { reportNonContactWarnings: false } : {})
      });
      const mapMetadata = packageMetadata ?? await readEditorSidecar(group, imported.map, limits);
      const packageMap = mapMetadata?.maps.find((map) => map.mapId === group.mapId);
      if (group.metadata) applyNativeMapMetadataXml(imported.map, textDecoder.decode(group.metadata.data));
      if (mapMetadata && packageMap) {
        applyNativePackageMetadata(imported.map, group, mapMetadata, packageMap);
      }
      const runtimeVisuals = mapMetadata && packageMap
        ? packageMap.files.runtime.map(name => {
          const file = mapMetadata.filesByPath.get(name.toLowerCase());
          if (!file) throw new Error(t("error.nativeVisualSourceInvalid"));
          return file;
        })
        : group.runtimeVisuals;
      
      
      if (!imported.map.nativeVisuals && runtimeVisuals?.length) {
        delete imported.map.background;
        const normalized = cloneMapState(imported.map);
        imported.map.nativeVisuals = captureNativeVisualSource(normalized, runtimeVisuals.filter(file => file.name !== `mapmeta${group.mapId}.xml`));
        archiveNativeVisualSource(imported.map.nativeVisuals);
      }
      if (imported.map.nativeVisuals) {
        delete imported.map.background;
      } else if (!imported.map.background && group.background) {
        imported.map.background = imageAsset(group.background.data, group.background.name);
      } else if (!imported.map.background) {
        warnings.push(t("warning.nativeBackgroundMissing", { id: group.mapId }));
      }
      if (mapMetadata && packageMap) {
        imported.map = await restoreNativePackageEditorSource(imported.map, mapMetadata, packageMap, runtimeVisuals ?? []);
      }
      imported.map.sourceXml = {
        ...(group.economy ? { economy: textDecoder.decode(group.economy.data) } : {}),
        ...(indexed.mapList ? { mapList: textDecoder.decode(indexed.mapList.data) } : {})
      };
      for (const area of Object.values(imported.map.areas)) area.sourceXmlIds = [area.id];
      if (packageMap?.sourceAreaTypeTokens) restoreSourceAreaTypeTokens(imported.map, packageMap.sourceAreaTypeTokens);
      maps.push(imported.map);
      warnings.push(...imported.warnings.map((warning) => t("warning.nativeMapPrefix", { id: group.mapId, message: warning })));
    } catch (error) {
      throw new Error(t("error.nativeMapInvalid", {
        id: group.mapId,
        reason: errorReason(error)
      }));
    }
  }

  if (maps.length === 0) throw new Error(t("error.nativeIncomplete"));
  const project = createProject(projectName);
  project.maps = maps;
  project.activeMapId = maps[0]!.mapId;
  project.updatedAt = new Date().toISOString();
  return { project, warnings };
}

export async function readNativeArchive(
  input: ArrayBuffer | Uint8Array,
  projectName?: string,
  limits: NativeImportLimits = DEFAULT_NATIVE_IMPORT_LIMITS
): Promise<NativePackageImport> {
  const files = await readZipFiles(input, limits);
  return initializeNativeImportRoundtrip(await readNativeFileSet(files, projectName, limits));
}

export async function initializeNativeImportRoundtrip(result: NativePackageImport): Promise<NativePackageImport> {
  for (const map of result.project.maps) await initializeMapRoundtrip(map);
  return result;
}

 
export async function readNativeCompatibilityArchive(input: ArrayBuffer | Uint8Array): Promise<NativePackageImport> {
  const files = await readZipFiles(input, DEFAULT_NATIVE_IMPORT_LIMITS);
  const result = await initializeNativeImportRoundtrip(await readNativeFileSet(files));
  const indexed = indexNativeFiles(files);
  for (const map of result.project.maps) if (!map.nativeVisuals) {
    const visuals = indexed.groups.find(group => group.mapId === map.mapId)?.runtimeVisuals;
    if (visuals?.length) {
      map.nativeVisuals = captureNativeVisualSource(map, visuals.filter(file => file.name !== `mapmeta${map.mapId}.xml`));
      const baseline = files.find(file => file.name === `maps/${map.mapId}/editor-project.json`);
      if (baseline) {
        
        
        const version = JSON.parse(textDecoder.decode(baseline.data)).rendererVersion;
        if (version !== undefined) map.nativeVisuals.rendererVersion = version;
      }
    }
  }
  return result;
}
