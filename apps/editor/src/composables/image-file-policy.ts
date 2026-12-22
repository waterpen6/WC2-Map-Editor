import archiveLimits from "../../../../packages/archive-limits.json";
import { t } from "@wc2/i18n";

export const IMAGE_FILE_LIMITS = {
  maxBytes: archiveLimits.maxImageBytes,
  maxDimension: 65_535,
  maxPixels: 1_000_000_000
} as const;

export const TEXTURE_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

const TEXTURE_IMAGE_MIME_BY_EXTENSION: Record<string, string> = Object.freeze({
  png: "image/png",
  apng: "image/apng",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif"
});

const TEXTURE_IMAGE_MIME_ALIASES: Record<string, string> = Object.freeze({
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-ms-bmp": "image/bmp",
  "image/x-png": "image/png"
});

const TEXTURE_IMAGE_MIME_TYPES = new Set(Object.values(TEXTURE_IMAGE_MIME_BY_EXTENSION));

export const TEXTURE_IMAGE_ACCEPT = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif",
  "image/apng",
  ".png",
  ".apng",
  ".jpg",
  ".jpeg",
  ".jpe",
  ".webp",
  ".gif",
  ".bmp",
  ".avif"
].join(",");

export function getTextureImageMimeType(file: Pick<File, "name" | "type">): string | null {
  const declaredType = file.type.trim().toLowerCase();
  const declaredMime = TEXTURE_IMAGE_MIME_ALIASES[declaredType] ?? declaredType;
  if (TEXTURE_IMAGE_MIME_TYPES.has(declaredMime)) return declaredMime;
  const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return extension ? TEXTURE_IMAGE_MIME_BY_EXTENSION[extension] ?? null : null;
}

export function assertTextureImageFile(file: Pick<File, "name" | "type" | "size">): string {
  if (file.size > TEXTURE_IMAGE_MAX_BYTES) throw new Error(t("error.textureMax8Mb"));
  const mimeType = getTextureImageMimeType(file);
  if (!mimeType) throw new Error(t("error.textureType"));
  return mimeType;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

function uint24le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
}

function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 24 || !signature.every((value, index) => bytes[index] === value)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isStartOfFrame) {
      return {
        width: ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0),
        height: ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0)
      };
    }
    offset += length + 2;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  const text = (offset: number, length: number): string => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.length < 30 || text(0, 4) !== "RIFF" || text(8, 4) !== "WEBP") return null;
  const chunk = text(12, 4);
  if (chunk === "VP8X") return { width: uint24le(bytes, 24) + 1, height: uint24le(bytes, 27) + 1 };
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const b0 = bytes[21] ?? 0;
    const b1 = bytes[22] ?? 0;
    const b2 = bytes[23] ?? 0;
    const b3 = bytes[24] ?? 0;
    return { width: 1 + b0 + ((b1 & 0x3f) << 8), height: 1 + (b1 >> 6) + (b2 << 2) + ((b3 & 0x0f) << 10) };
  }
  if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return {
      width: ((bytes[27] ?? 0) << 8 | (bytes[26] ?? 0)) & 0x3fff,
      height: ((bytes[29] ?? 0) << 8 | (bytes[28] ?? 0)) & 0x3fff
    };
  }
  return null;
}

function gifDimensions(bytes: Uint8Array): ImageDimensions | null {
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  if (bytes.length < 10 || (signature !== "GIF87a" && signature !== "GIF89a")) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
}

function bmpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
}

function avifDimensions(bytes: Uint8Array): ImageDimensions | null {
  for (let offset = 4; offset + 16 <= bytes.length; offset += 1) {
    if (bytes[offset] !== 0x69 || bytes[offset + 1] !== 0x73 || bytes[offset + 2] !== 0x70 || bytes[offset + 3] !== 0x65) {
      continue;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset + 8, 8);
    const width = view.getUint32(0, false);
    const height = view.getUint32(4, false);
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

export function readImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  return pngDimensions(bytes)
    ?? jpegDimensions(bytes)
    ?? webpDimensions(bytes)
    ?? gifDimensions(bytes)
    ?? bmpDimensions(bytes)
    ?? avifDimensions(bytes);
}

export function assertImageDimensions(dimensions: ImageDimensions): void {
  const { width, height } = dimensions;
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width <= 0 || height <= 0 || width > IMAGE_FILE_LIMITS.maxDimension || height > IMAGE_FILE_LIMITS.maxDimension) {
    throw new Error(t("error.imageDimensionRange", { max: IMAGE_FILE_LIMITS.maxDimension }));
  }
  if (width * height > IMAGE_FILE_LIMITS.maxPixels) {
    throw new Error(t("error.imagePixelBudget", { max: IMAGE_FILE_LIMITS.maxPixels.toLocaleString() }));
  }
}

export async function assertSafeImageFile(file: File): Promise<ImageDimensions | null> {
  if (file.size <= 0 || file.size > IMAGE_FILE_LIMITS.maxBytes) throw new Error(t("error.imageFileLimit"));
  const lower = file.name.toLowerCase();
  const supported = /\.(?:png|webp|jpe?g)$/.test(lower) || /^image\/(?:png|webp|jpeg)$/i.test(file.type);
  if (!supported) throw new Error(t("error.invalidImageType"));
  const header = new Uint8Array(await file.slice(0, Math.min(file.size, 256 * 1024)).arrayBuffer());
  const dimensions = readImageDimensions(header);
  if (dimensions) assertImageDimensions(dimensions);
  return dimensions;
}
