import { MAX_MAP_OBJECT_GROUPS, MAX_MAP_RASTER_BYTES } from "@wc2/domain";
import { t } from "@wc2/i18n";
import archiveLimits from "../../archive-limits.json";

export const PROJECT_ARCHIVE_LIMITS = {
  maxArchiveBytes: archiveLimits.maxArchiveBytes,
  maxEntries: archiveLimits.maxEntries,
  maxTotalUncompressedBytes: archiveLimits.maxUncompressedBytes,
  
  
  maxProjectJsonBytes: 128 * 1024 * 1024,
  maxAssetBytes: archiveLimits.maxImageBytes,
  maxNameLength: 200,
  maxLabelLength: 500,
  maxObjectGroups: MAX_MAP_OBJECT_GROUPS
} as const;

export function mapEntryByteLimit(path: string): number {
  if (/^maps\/\d+\/assets\/[^/]+$/.test(path)) return PROJECT_ARCHIVE_LIMITS.maxAssetBytes;
  if (path === "project.json") return PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes;
  if (/(?:^|\/)(?:editor-project\.wc2map|mapeditor\d+\.zip)$/.test(path)) return PROJECT_ARCHIVE_LIMITS.maxArchiveBytes;
  return /(?:^|\/)(?:areamark\d+\.raw|area-ids\.bin)$/.test(path)
    ? MAX_MAP_RASTER_BYTES
    : archiveLimits.maxEntryBytes;
}

export function safeArchivePath(value: string): string {
  const path = value.replaceAll("\\", "/");
  if (!path || path.startsWith("/") || path.includes("../") || /^[a-zA-Z]:/.test(path)) {
    throw new Error(t("error.projectIllegalPath", { path: value }));
  }
  return path;
}
