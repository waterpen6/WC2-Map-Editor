import encodeWebp, { init } from "@jsquash/webp/encode.js";
import { RUNTIME_WEBP_OPTIONS } from "./webp-options";
import webpWasm from "@jsquash/webp/codec/enc/webp_enc.wasm?url";
import webpSimdWasm from "@jsquash/webp/codec/enc/webp_enc_simd.wasm?url";
import type { WebpEncodeRequest } from "./webp-encoder";

let ready: ReturnType<typeof init> | undefined;
let surface: OffscreenCanvas | undefined;

self.onmessage = async (event: MessageEvent<WebpEncodeRequest>) => {
  const input = event.data;
  try {
    ready ??= init({ locateFile: (name: string) => name.includes("simd") ? webpSimdWasm : webpWasm });
    const module = await ready;
    let pixels: ImageData;
    if ("bitmap" in input) {
      const { bitmap } = input;
      surface ??= new OffscreenCanvas(bitmap.width, bitmap.height);
      if (surface.width !== bitmap.width || surface.height !== bitmap.height) {
        surface.width = bitmap.width;
        surface.height = bitmap.height;
      }
      const context = surface.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Cannot read export bitmap");
      context.globalCompositeOperation = "copy";
      context.drawImage(bitmap, 0, 0);
      pixels = context.getImageData(0, 0, bitmap.width, bitmap.height);
    } else {
      const { width, height, data: buffer, byteOffset, byteLength } = input;
      pixels = new ImageData(new Uint8ClampedArray(buffer, byteOffset, byteLength), width, height);
    }
    const data = await encodeWebp(pixels, RUNTIME_WEBP_OPTIONS);
    const wasmBytes = (module as typeof module & { HEAPU8?: Uint8Array }).HEAPU8?.byteLength;
    self.postMessage({ data, wasmBytes }, { transfer: [data] });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    if ("bitmap" in input) input.bitmap.close();
  }
};
