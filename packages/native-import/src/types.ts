import { MAX_MAP_RASTER_BYTES, type MapProject } from "@wc2/domain";
import archiveLimits from "../../archive-limits.json";

export interface NamedNativeFile {
  name: string;
  data: Uint8Array;
}

export interface NativePackageImport {
  project: MapProject;
  warnings: string[];
}

export interface NativeImportLimits {
  maxArchiveBytes: number;
  maxUncompressedBytes: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxImageBytes?: number;
  maxRasterEntryBytes?: number;
  maxMaps: number;
}

export const DEFAULT_NATIVE_IMPORT_LIMITS: NativeImportLimits = {
  maxArchiveBytes: archiveLimits.maxArchiveBytes,
  maxUncompressedBytes: archiveLimits.maxUncompressedBytes,
  maxEntries: archiveLimits.maxEntries,
  maxEntryBytes: 96 * 1024 * 1024,
  maxImageBytes: archiveLimits.maxImageBytes,
  maxRasterEntryBytes: MAX_MAP_RASTER_BYTES,
  maxMaps: 32
};

export function nativeEntryByteLimit(name: string, limits: NativeImportLimits): number {
  if (/^maps\/\d+\/assets\/[^/]+$/.test(name)) return limits.maxImageBytes ?? limits.maxEntryBytes;
  if (/(?:^|\/)(?:editor-project\.wc2map|mapeditor\d+\.zip)$/.test(name)) return limits.maxArchiveBytes;
  return /(?:^|\/)(?:areamark\d+\.raw|area-ids\.bin)$/.test(name)
    ? limits.maxRasterEntryBytes ?? limits.maxEntryBytes : limits.maxEntryBytes;
}
