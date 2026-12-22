import { t } from "@wc2/i18n";
import { STREAM_IMAGE_PIXELS } from '../services/png-stream';

type PngDecodeResponse =
  | { ok: true; type: "decode"; pixels: ArrayBuffer }
  | { ok: true; type: "encode"; bytes: ArrayBuffer }
  | { ok: false; message: string };

export async function decodePngFileInWorker(
  file: File,
  width: number,
  height: number,
  signal?: AbortSignal
): Promise<ImageData> {
  if (typeof window !== 'undefined' && window.wc2Desktop?.decodeImagePixels
    && width * height <= STREAM_IMAGE_PIXELS) {
    const header = new Uint8Array(await file.slice(0, 29).arrayBuffer());
    const view = new DataView(header.buffer);
    if (header.length === 29 && header[28] === 0 && view.getUint32(16) * view.getUint32(20) > STREAM_IMAGE_PIXELS) {
      signal?.throwIfAborted();
      const input = new ArrayBuffer(16 + file.size), request = new DataView(input);
      [0x31445057, width, height, file.size].forEach((value, i) => request.setUint32(i * 4, value, true));
      new Uint8Array(input, 16).set(new Uint8Array(await file.arrayBuffer()));
      signal?.throwIfAborted();
      const id = crypto.randomUUID();
      const abort = () => { void window.wc2Desktop?.cancelImageDecode?.(id); };
      signal?.addEventListener('abort', abort, { once: true });
      try {
        const pixels = await window.wc2Desktop.decodeImagePixels(id, input);
        signal?.throwIfAborted();
        if (pixels.byteLength !== width * height * 4) throw new Error(t('error.imageDecode'));
        return new ImageData(new Uint8ClampedArray(pixels), width, height);
      } finally { signal?.removeEventListener('abort', abort); }
    }
  }
  return new Promise<ImageData>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const worker = new Worker(new URL("../workers/png-decode.worker.ts", import.meta.url), { type: "module" });
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      action();
    };
    const abort = () => finish(() => reject(signal!.reason));
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<PngDecodeResponse>) => {
      const response = event.data;
      if (!response.ok) {
        finish(() => reject(new Error(response.message || t("error.imageDecode"))));
        return;
      }
      if (response.type !== "decode") {
        finish(() => reject(new Error(t("error.imageDecode"))));
        return;
      }
      try {
        const image = new ImageData(new Uint8ClampedArray(response.pixels), width, height);
        finish(() => resolve(image));
      } catch (error) { finish(() => reject(error)); }
    };
    worker.onerror = () => finish(() => reject(new Error(t("error.imageDecode"))));
    worker.onmessageerror = () => finish(() => reject(new Error(t("error.imageDecode"))));
    try { worker.postMessage({ type: "decode", file, width, height }); }
    catch (error) { finish(() => reject(error)); }
  });
}

export function encodePngImageInWorker(image: ImageData): Promise<Blob> {
  const pixels = image.data.slice().buffer as ArrayBuffer;
  return new Promise<Blob>((resolve, reject) => {
    const worker = new Worker(new URL("../workers/png-decode.worker.ts", import.meta.url), { type: "module" });
    const finish = (action: () => void): void => {
      worker.terminate();
      action();
    };
    worker.onmessage = (event: MessageEvent<PngDecodeResponse>) => {
      const response = event.data;
      if (!response.ok || response.type !== "encode") {
        finish(() => reject(new Error(t("error.imageDecode"))));
        return;
      }
      finish(() => resolve(new Blob([response.bytes], { type: "image/png" })));
    };
    worker.onerror = () => finish(() => reject(new Error(t("error.imageDecode"))));
    worker.onmessageerror = () => finish(() => reject(new Error(t("error.imageDecode"))));
    worker.postMessage({
      type: "encode",
      pixels,
      width: image.width,
      height: image.height
    }, [pixels]);
  });
}
