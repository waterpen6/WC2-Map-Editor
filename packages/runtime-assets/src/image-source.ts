import { loadCanvasImage } from "./canvas";

export interface EncodedCanvasImage {
  blob: Blob;
  width: number;
  height: number;
}

export async function prepareEncodedCanvasImage(source: string): Promise<EncodedCanvasImage> {
  const response = await fetch(source);
  const blob = await response.blob();
  const header = new Uint8Array(await blob.slice(0, Math.min(blob.size, 256 * 1024)).arrayBuffer());
  const dimensions = readImageDimensions(header);
  if (dimensions) return { blob, ...dimensions };
  const bitmap = await createImageBitmap(blob);
  try {
    return { blob, width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

export async function decodeCanvasImageTile(
  source: EncodedCanvasImage,
  mapWidth: number,
  mapHeight: number,
  bounds: { x: number; y: number; width: number; height: number; pixelRatio?: number },
  decoded?: ImageBitmap
): Promise<CanvasImageSource> {
  const sourceX = Math.max(0, Math.floor(bounds.x / mapWidth * source.width));
  const sourceY = Math.max(0, Math.floor(bounds.y / mapHeight * source.height));
  const sourceRight = Math.min(source.width, Math.ceil((bounds.x + bounds.width) / mapWidth * source.width));
  const sourceBottom = Math.min(source.height, Math.ceil((bounds.y + bounds.height) / mapHeight * source.height));
  const sourceWidth = sourceRight - sourceX;
  const sourceHeight = sourceBottom - sourceY;
  const outputWidth = Math.max(1, Math.round(bounds.width * (bounds.pixelRatio ?? 1)));
  const outputHeight = Math.max(1, Math.round(bounds.height * (bounds.pixelRatio ?? 1)));
  const canvas = new OffscreenCanvas(outputWidth, outputHeight);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法分配图片图层输出画布。");
  if (sourceWidth <= 0 || sourceHeight <= 0) return canvas.transferToImageBitmap();
  const dx = (sourceX / source.width * mapWidth - bounds.x) / bounds.width * outputWidth;
  const dy = (sourceY / source.height * mapHeight - bounds.y) / bounds.height * outputHeight;
  const dw = sourceWidth / source.width * mapWidth / bounds.width * outputWidth;
  const dh = sourceHeight / source.height * mapHeight / bounds.height * outputHeight;
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(
      decoded ?? source.blob,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      {
        resizeWidth: Math.max(1, Math.min(sourceWidth, outputWidth + 2, Math.ceil(dw))),
        resizeHeight: Math.max(1, Math.min(sourceHeight, outputHeight + 2, Math.ceil(dh))),
        resizeQuality: "high"
      }
    );
    try { context.drawImage(bitmap, dx, dy, dw, dh); return canvas.transferToImageBitmap(); }
    finally { bitmap.close(); canvas.width = canvas.height = 0; }
  }

  const url = URL.createObjectURL(source.blob);
  try {
    const image = await loadCanvasImage(url);
    context.drawImage(
      image,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      dx,
      dy,
      dw,
      dh
    );
    image.src = "";
    return canvas.transferToImageBitmap();
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

export function releaseCanvasImage(source: CanvasImageSource): void {
  const releasable = source as CanvasImageSource & { close?: () => void };
  if (typeof releasable.close === "function") {
    releasable.close();
    return;
  }
  if (source instanceof HTMLCanvasElement) {
    source.width = 0;
    source.height = 0;
  }
}

function readImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  return pngDimensions(bytes) ?? jpegDimensions(bytes) ?? webpDimensions(bytes);
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 24 || !signature.every((value, index) => bytes[index] === value)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd8 || marker === 0xd9 || marker >= 0xd0 && marker <= 0xd7) {
      offset += 2;
      continue;
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        width: ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0),
        height: ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0)
      };
    }
    offset += length + 2;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const text = (offset: number, length: number): string => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.length < 30 || text(0, 4) !== "RIFF" || text(8, 4) !== "WEBP") return null;
  const chunk = text(12, 4);
  if (chunk === "VP8X") {
    return {
      width: 1 + (bytes[24] ?? 0) + ((bytes[25] ?? 0) << 8) + ((bytes[26] ?? 0) << 16),
      height: 1 + (bytes[27] ?? 0) + ((bytes[28] ?? 0) << 8) + ((bytes[29] ?? 0) << 16)
    };
  }
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const b0 = bytes[21] ?? 0;
    const b1 = bytes[22] ?? 0;
    const b2 = bytes[23] ?? 0;
    const b3 = bytes[24] ?? 0;
    return {
      width: 1 + b0 + ((b1 & 0x3f) << 8),
      height: 1 + (b1 >> 6) + (b2 << 2) + ((b3 & 0x0f) << 10)
    };
  }
  if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return {
      width: (((bytes[27] ?? 0) << 8) | (bytes[26] ?? 0)) & 0x3fff,
      height: (((bytes[29] ?? 0) << 8) | (bytes[28] ?? 0)) & 0x3fff
    };
  }
  return null;
}
