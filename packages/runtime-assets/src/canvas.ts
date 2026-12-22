import { t } from "@wc2/i18n";
import encodeWebp, { init as initWebp } from "@jsquash/webp/encode.js";
import webpWasm from "@jsquash/webp/codec/enc/webp_enc.wasm?url";
import webpSimdWasm from "@jsquash/webp/codec/enc/webp_enc_simd.wasm?url";
import type { WebpEncoder } from "./webp-encoder";
import { RUNTIME_WEBP_OPTIONS } from "./webp-options";

let webpReady: Promise<unknown> | undefined;

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function loadCanvasImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(t("error.imageResource", { source })));
    image.src = source;
  });
}

export async function canvasToBlob(canvas: HTMLCanvasElement, type: "image/png" | "image/webp", encoder?: WebpEncoder): Promise<Blob> {
  if (type === "image/webp") {
    if (encoder) return encoder.encodeCanvas(canvas);
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("error.canvasEncode", { type }));
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    
    
    webpReady ??= initWebp({ locateFile: (name: string) => name.includes("simd") ? webpSimdWasm : webpWasm });
    await webpReady;
    const encoded = await encodeWebp(pixels, RUNTIME_WEBP_OPTIONS);
    return new Blob([encoded], { type });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error(t("error.canvasEncode", { type })));
        return;
      }
      resolve(blob);
    }, type);
  });
}

export function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace("#", "");
  const expanded = normalized.length === 3 ? normalized.split("").map((part) => part + part).join("") : normalized;
  const value = Number.parseInt(expanded, 16);
  return Number.isFinite(value) ? [(value >> 16) & 255, (value >> 8) & 255, value & 255] : [128, 128, 128];
}
