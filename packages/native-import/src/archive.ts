import JSZip, { type JSZipObject } from "jszip";
import type { NamedNativeFile, NativeImportLimits } from "./types";
import { t } from "@wc2/i18n";
import { readVerifiedZipEntry } from "@wc2/project";
import { nativeEntryByteLimit } from "./types";

interface ZipDataInfo {
  uncompressedSize?: number;
}

interface ZipEntryWithOriginalName extends JSZipObject {
  unsafeOriginalName?: string;
}

function errorReason(error: unknown): string {
  const value = error instanceof Error ? error.message : String(error);
  return value.trim() || t("error.unknownReason");
}

function uncompressedSize(entry: JSZipObject): number | undefined {
  return (entry as JSZipObject & { _data?: ZipDataInfo })._data?.uncompressedSize;
}

function archiveEntryName(entry: JSZipObject): string {
  const original = (entry as ZipEntryWithOriginalName).unsafeOriginalName ?? entry.name;
  const normalized = original.replaceAll("\\", "/");
  const parts = normalized.split("/");
  if (!normalized
    || original.includes("\\")
    || normalized.includes("\0")
    || normalized.startsWith("/")
    || /^[a-z]:/i.test(normalized)
    || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(t("error.nativePackagePathInvalid", { name: original }));
  }
  return normalized;
}

export async function readZipFiles(
  input: ArrayBuffer | Uint8Array,
  limits: NativeImportLimits,
  requiredEntry = "manifest.json"
): Promise<NamedNativeFile[]> {
  if (input.byteLength > limits.maxArchiveBytes) throw new Error(t("error.nativeArchiveLarge"));
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input, { createFolders: false });
  } catch (error) {
    throw new Error(t("error.nativeArchiveDamaged", { reason: errorReason(error) }));
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length > limits.maxEntries) throw new Error(t("error.nativeArchiveCount", { count: limits.maxEntries }));
  if (!zip.file(requiredEntry)) throw new Error(t("error.nativePackageFileMissing", { name: requiredEntry }));
  const names = new Map<JSZipObject, string>();
  const pathKeys = new Set<string>();
  for (const entry of entries) {
    const name = archiveEntryName(entry);
    const key = name.toLowerCase();
    if (pathKeys.has(key)) throw new Error(t("error.nativePackageDuplicateFile", { name }));
    pathKeys.add(key);
    names.set(entry, name);
  }
  let declaredTotalBytes = 0;
  for (const entry of entries) {
    const declaredSize = uncompressedSize(entry);
    if (declaredSize === undefined) continue;
    if (declaredSize > nativeEntryByteLimit(entry.name, limits)) {
      throw new Error(t("error.nativeArchiveEntryLarge", { name: entry.name }));
    }
    declaredTotalBytes += declaredSize;
    if (!Number.isSafeInteger(declaredTotalBytes) || declaredTotalBytes > limits.maxUncompressedBytes) {
      throw new Error(t("error.nativePackageUncompressedLarge", { limit: limits.maxUncompressedBytes }));
    }
  }
  const files: NamedNativeFile[] = [];
  let totalBytes = 0;
  for (const entry of entries) {
    let data: Uint8Array;
    try {
      data = await readVerifiedZipEntry(entry, nativeEntryByteLimit(entry.name, limits), true);
    } catch (error) {
      throw new Error(t("error.nativeArchiveEntryDamaged", {
        name: entry.name,
        reason: errorReason(error)
      }));
    }
    if (data.byteLength > nativeEntryByteLimit(entry.name, limits)) throw new Error(t("error.nativeArchiveEntryLarge", { name: entry.name }));
    totalBytes += data.byteLength;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > limits.maxUncompressedBytes) {
      throw new Error(t("error.nativePackageUncompressedLarge", { limit: limits.maxUncompressedBytes }));
    }
    files.push({ name: names.get(entry) ?? entry.name, data });
  }
  return files;
}
