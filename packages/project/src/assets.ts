import JSZip from "jszip";
import type { SourceAsset } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { PROJECT_ARCHIVE_LIMITS, safeArchivePath } from "./limits";
import type { ArchivedAsset } from "./types";
import { StreamingArchiveWriter } from "./streaming-archive";

const PROJECT_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/apng",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif"
]);

export function normalizeProjectImageMimeType(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!PROJECT_IMAGE_MIME_TYPES.has(normalized)) throw new Error(t("error.projectImageType", { type: value }));
  return normalized;
}

export function parseDataUrl(asset: SourceAsset): Uint8Array {
  normalizeProjectImageMimeType(asset.mimeType);
  const separator = asset.dataUrl.indexOf(",");
  if (separator < 0) throw new Error(t("error.projectDataUrl", { name: asset.name }));
  const metadata = asset.dataUrl.slice(0, separator);
  const body = asset.dataUrl.slice(separator + 1);
  let bytes: Uint8Array;
  if (metadata.includes(";base64")) {
    const binary = atob(body);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(body));
  }
  if (bytes.byteLength > PROJECT_ARCHIVE_LIMITS.maxAssetBytes) throw new Error(t("error.projectAssetLarge", { name: asset.name }));
  return bytes;
}

export async function readAssetBytes(asset: SourceAsset): Promise<Uint8Array> {
  if (asset.blob) {
    if (asset.blob.size > PROJECT_ARCHIVE_LIMITS.maxAssetBytes) {
      throw new Error(t("error.projectAssetLarge", { name: asset.name }));
    }
    return new Uint8Array(await asset.blob.arrayBuffer());
  }
  if (asset.dataUrl.startsWith("data:")) return parseDataUrl(asset);
  const response = await fetch(asset.dataUrl);
  const blob = await response.blob();
  if (blob.size > PROJECT_ARCHIVE_LIMITS.maxAssetBytes) {
    throw new Error(t("error.projectAssetLarge", { name: asset.name }));
  }
  return new Uint8Array(await blob.arrayBuffer());
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  const normalizedMimeType = normalizeProjectImageMimeType(mimeType);
  let binary = "";
  const chunkSize = 32768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${normalizedMimeType};base64,${btoa(binary)}`;
}

export async function archiveAsset(
  zip: JSZip | StreamingArchiveWriter,
  mapId: number,
  role: "background" | "source-mask" | "source-color-grid" | "area-texture" | "ocean-texture" | `texture-${number}-${string}` | `annotation-${string}` | `layer-${number}-${string}`,
  asset: SourceAsset
): Promise<ArchivedAsset> {
  const mimeType = normalizeProjectImageMimeType(asset.mimeType);
  const safeName = asset.name.replace(/[^a-zA-Z0-9._-]+/g, "-") || `${role}.bin`;
  const file = safeArchivePath(`maps/${mapId}/assets/${role}-${safeName}`);
  if (asset.blob) {
    if (asset.blob.size > PROJECT_ARCHIVE_LIMITS.maxAssetBytes) {
      throw new Error(t("error.projectAssetLarge", { name: asset.name }));
    }
    if (zip instanceof StreamingArchiveWriter) await zip.add(file, asset.blob);
    else zip.file(file, asset.blob);
  } else {
    const bytes = await readAssetBytes(asset);
    if (zip instanceof StreamingArchiveWriter) await zip.add(file, bytes);
    else zip.file(file, bytes);
  }
  const { dataUrl: _url, blob: _blob, ...metadata } = asset;
  return { ...metadata, name: asset.name.slice(0, PROJECT_ARCHIVE_LIMITS.maxNameLength), mimeType, file,
    ...(asset.bounds ? { bounds: { ...asset.bounds } } : {}),
    ...(asset.textureSampling ? { textureSampling: asset.textureSampling } : {}) };
}

export async function restoreAsset(zip: JSZip, asset: ArchivedAsset | undefined): Promise<SourceAsset | undefined> {
  if (!asset) return undefined;
  const file = safeArchivePath(asset.file);
  const entry = zip.file(file);
  if (!entry) throw new Error(t("error.projectAssetMissing", { file }));
  const mimeType = normalizeProjectImageMimeType(asset.mimeType);
  const { file: _file, ...metadata } = asset;
  if (typeof document !== "undefined" && typeof URL.createObjectURL === "function") {
    const blob = await entry.async("blob");
    if (blob.size > PROJECT_ARCHIVE_LIMITS.maxAssetBytes) {
      throw new Error(t("error.projectAssetExtractedLarge", { name: asset.name }));
    }
    const typedBlob = blob.type === mimeType ? blob : blob.slice(0, blob.size, mimeType);
    return { ...metadata, name: asset.name, mimeType, dataUrl: URL.createObjectURL(typedBlob), blob: typedBlob,
      ...(asset.bounds ? { bounds: { ...asset.bounds } } : {}),
      ...(asset.textureSampling ? { textureSampling: asset.textureSampling } : {}) };
  }
  const bytes = await entry.async("uint8array");
  if (bytes.byteLength > PROJECT_ARCHIVE_LIMITS.maxAssetBytes) throw new Error(t("error.projectAssetExtractedLarge", { name: asset.name }));
  return { ...metadata, name: asset.name, mimeType, dataUrl: bytesToDataUrl(bytes, mimeType),
    ...(asset.bounds ? { bounds: { ...asset.bounds } } : {}),
    ...(asset.textureSampling ? { textureSampling: asset.textureSampling } : {}) };
}
