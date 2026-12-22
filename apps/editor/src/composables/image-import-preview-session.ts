import type { ImageImportOptions, ImageImportResult } from "@wc2/image-import";
import { installNativeSourceContoursSteps, installNativeGenerationSteps } from '@wc2/image-import';
import { consumeInSlices } from '../services/cooperative-work';
import { imagePreviewGeometry } from '../render/image-preview-geometry';
import { getLocale, t } from "@wc2/i18n";
import { fileToImageData, imageDataToPngAsset } from "./files";
import type { ImageImportRequest, ImageImportResponse, ImageRegionPreview } from "../workers/image-import-protocol";
import { ImageRegionPreviewClient } from './image-region-preview-client';
import { mapContentLayer } from '@wc2/domain';
import { unpackImageGeometry, type PackedImageGeometry } from '../workers/image-import-geometry';
import { STREAM_IMAGE_PIXELS } from '../services/png-stream';
import { nativeImageError } from '../services/native-image-error';

interface Job {
  id: number;
  image: ImageData;
  terrain: ImageData | undefined;
  options: ImageImportOptions;
  signal: AbortSignal | undefined;
  resolve(result: ImageImportResult): void;
  reject(error: Error): void;
  abort(): void;
}

 
export class ImageImportPreviewSession {
  private worker: Worker | null = null;
  private active: Job | null = null;
  private queued: Job | null = null;
  private nextId = 0;
  private sourceId = 0;
  private sentImage: ImageData | undefined;
  private sentTerrain: ImageData | undefined;
  private files = new Map<string, { file: File; sampling: string; controller: AbortController; promise: Promise<{ imageData: ImageData; blob: Blob; original: { width: number; height: number } | undefined }> }>();
  private urls = new Map<string, { url: string; controller: AbortController; promise: Promise<ImageData> }>();
  private encoded = new WeakMap<ImageData, Promise<Blob>>();
  private geometry: ReturnType<typeof unpackImageGeometry> | null = null;
  private packedGeometry: PackedImageGeometry | null = null;
  private readonly regions: ImageRegionPreviewClient | null;
  private regionsPending = false;
  private dispatchTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly nativeSession = crypto.randomUUID();
  private transferred = new WeakSet<ImageData>();
  private decodeTail: Promise<unknown> = Promise.resolve();
  private encodingController = new AbortController();

  constructor(onRegions?: (preview: ImageRegionPreview | null) => void) {
    this.regions = onRegions && !window.wc2Desktop?.calculateImagePreview ? new ImageRegionPreviewClient(value => {
      onRegions(value);
      this.regionsPending = false;
      this.scheduleDispatch();
    }, error => this.fail(error)) : null;
  }

  async readFile(role: "source" | "mask", file: File, samplingKey: string, sampling?: Parameters<typeof fileToImageData>[1]) {
    let cached = this.files.get(role);
    if (!cached || cached.file !== file || cached.sampling !== samplingKey) {
      cached?.controller.abort();
      const controller = new AbortController();
      let original: { width: number; height: number } | undefined;
      const trackedSampling = typeof sampling === "function"
        ? (dimensions: { width: number; height: number }) => { original = dimensions; return sampling(dimensions); }
        : sampling;
      const promise = this.decodeTail.catch(() => undefined).then(() => fileToImageData(file, trackedSampling, controller.signal)).then(async decoded => {
        URL.revokeObjectURL(decoded.dataUrl);
        controller.signal.throwIfAborted();
        original ??= decoded.original;
        if (original?.width === decoded.imageData.width && original.height === decoded.imageData.height) {
          const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
          if ([137,80,78,71,13,10,26,10].every((byte,i) => signature[i] === byte)) this.encoded.set(decoded.imageData, Promise.resolve(decoded.blob));
        }
        return { imageData: decoded.imageData, blob: decoded.blob, original };
      });
      this.decodeTail = promise;
      cached = { file, sampling: samplingKey, controller, promise };
      this.files.set(role, cached);
      void promise.catch(() => { if (this.files.get(role)?.promise === promise) this.files.delete(role); });
    }
    const decoded = await cached.promise;
    cached.controller.signal.throwIfAborted();
    if (typeof sampling === "function" && decoded.original) sampling(decoded.original);
    return { ...decoded, dataUrl: URL.createObjectURL(decoded.blob) };
  }

  readUrl(role: "source" | "terrain", url: string, decode: (url: string, signal: AbortSignal) => Promise<ImageData>): Promise<ImageData> {
    let cached = this.urls.get(role);
    if (!cached || cached.url !== url) {
      cached?.controller.abort();
      const controller = new AbortController();
      const promise = this.decodeTail.catch(() => undefined).then(() => {
        controller.signal.throwIfAborted();
        return decode(url, controller.signal);
      }).then(image => { controller.signal.throwIfAborted(); return image; });
      this.decodeTail = promise;
      cached = { url, controller, promise };
      this.urls.set(role, cached);
      void promise.catch(() => { if (this.urls.get(role)?.promise === promise) this.urls.delete(role); });
    }
    return cached.promise;
  }

  async png(image: ImageData): Promise<{ dataUrl: string; blob: Blob }> {
    const signal = this.encodingController.signal;
    let pending = this.encoded.get(image);
    if (!pending) {
      pending = imageDataToPngAsset(image, signal).then(asset => { URL.revokeObjectURL(asset.dataUrl); return asset.blob; });
      this.encoded.set(image, pending);
      void pending.catch(() => this.encoded.delete(image));
    }
    const blob = await pending;
    signal.throwIfAborted();
    return { blob, dataUrl: URL.createObjectURL(blob) };
  }

  run(image: ImageData, options: ImageImportOptions, terrain?: ImageData, signal?: AbortSignal): Promise<ImageImportResult> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(abortError()); return; }
      clearTimeout(this.dispatchTimer);
      if (this.active && (this.regions || window.wc2Desktop?.calculateImagePreview)) {
        void window.wc2Desktop?.cancelImagePreview?.(`${this.nativeSession}:${this.active.id}`);
        this.active.abort(); this.active = null;
        this.worker?.terminate(); this.worker = null;
        this.sentImage = this.sentTerrain = undefined;
        this.geometry = null; this.packedGeometry = null;
      }
      const job: Job = { id: ++this.nextId, image, options, terrain, signal, resolve, reject,
        abort: () => {
          signal?.removeEventListener("abort", job.abort);
          if (this.queued === job) this.queued = null;
          void window.wc2Desktop?.cancelImagePreview?.(`${this.nativeSession}:${job.id}`);
          if (this.active === job && (this.transferred.has(job.image) || job.terrain && this.transferred.has(job.terrain))) {
            this.resetTransferredWorker();
            this.active = null;
          }
          reject(abortError());
        }
      };
      signal?.addEventListener("abort", job.abort, { once: true });
      this.queued?.abort();
      this.queued = job;
      const large = image.width * image.height > STREAM_IMAGE_PIXELS;
      this.regionsPending = this.regions !== null && !large;
      if (large) {
        this.regions?.request(image, { ...options, strictSourceRegions: false }, signal);
        this.dispatch();
      } else {
        this.regions?.request(image, options, signal);
        if (!this.regions) this.dispatch();
      }
    });
  }

  dispose(): void {
    clearTimeout(this.dispatchTimer);
    this.active?.abort(); this.queued?.abort();
    this.active = this.queued = null;
    this.worker?.terminate(); this.worker = null;
    this.sentImage = this.sentTerrain = undefined;
    for (const cached of this.files.values()) cached.controller.abort();
    for (const cached of this.urls.values()) cached.controller.abort();
    this.files.clear(); this.urls.clear(); this.encoded = new WeakMap();
    this.decodeTail = Promise.resolve();
    this.encodingController.abort(); this.encodingController = new AbortController();
    this.geometry = null;
    this.packedGeometry = null;
    this.regions?.dispose();
  }

  private dispatch(): void {
    if (this.active || !this.queued) return;
    const job = this.queued;
    this.queued = null;
    this.active = job;
    if (!this.worker) {
      try { this.worker = new Worker(new URL("../workers/image-import.worker.ts", import.meta.url), { type: "module" }); }
      catch (error) { this.fail(error instanceof Error ? error : new Error(t('error.workerImageThread'))); return; }
      this.worker.onmessage = async (event: MessageEvent<ImageImportResponse>) => {
        const current = this.active, response = event.data;
        if (!current || response.requestId !== current.id) return;
        if ('type' in response) {
          if (response.type === 'native-contours') {
            const worker = this.worker!;
            void window.wc2Desktop!.calculateImagePreview!(`${this.nativeSession}:${current.id}`, response.data).then(data => {
              if (this.active === current && this.worker === worker) worker.postMessage({ type: 'native-result', requestId: current.id, data }, [data]);
            }, cause => {
              if (this.active === current && this.worker === worker) worker.postMessage({ type: 'native-result', requestId: current.id, error: nativeImageError(cause).message });
            });
            return;
          }
          if (response.type !== 'ready') return;
          this.worker!.postMessage({ type: current.signal?.aborted ? 'discard' : 'publish', requestId: current.id });
          if (current.signal?.aborted) {
            this.active = null;
            current.signal.removeEventListener('abort', current.abort);
            this.scheduleDispatch();
          }
          return;
        }
        try {
        if (response.ok && response.nativeGeometry && !current.signal?.aborted) {
          const magic = new DataView(response.nativeGeometry).getUint32(0,true);
          const isCurrent = () => this.active === current && !current.signal?.aborted;
          const offset = magic === 0x314e4757 || magic === 0x324e4757
            ? await consumeInSlices(installNativeGenerationSteps(response.result,current.options,response.nativeGeometry), isCurrent) : 0;
          const { terrainCoast, ...geometry } = await consumeInSlices(installNativeSourceContoursSteps(response.result.map, response.nativeGeometry,offset), isCurrent);
          imagePreviewGeometry.set(response.result.map, { geometry, terrainCoast, fields: null });
        }
        if (response.ok && response.geometry) {
          if (response.geometry !== 'retained') { this.packedGeometry = response.geometry; this.geometry = null; }
          if (!current.signal?.aborted) {
            if (!this.geometry && this.packedGeometry) this.geometry = unpackImageGeometry(this.packedGeometry);
            if (!this.geometry) { this.fail(new Error(t('error.workerImageThread'))); return; }
            const layer=mapContentLayer(response.result.map)!;
            layer.vectorBoundaries=this.geometry.boundaries; layer.vectorAreaShapes=this.geometry.shapes;
          }
        }
        } catch (cause) {
          if (this.active !== current) return;
          if (current.signal?.aborted) { this.active = null; this.scheduleDispatch(); return; }
          this.fail(cause instanceof Error ? cause : new Error(t('error.workerImageThread'))); return;
        }
        this.active = null;
        current.signal?.removeEventListener("abort", current.abort);
        if (!current.signal?.aborted) {
          if (response.ok) current.resolve(response.result);
          else current.reject(new Error(response.message));
        }
        this.scheduleDispatch();
      };
      this.worker.onerror = event => this.fail(new Error(event.message || t("error.workerImageThread")));
      this.worker.onmessageerror = () => this.fail(new Error(t("error.workerImageThread")));
    }
    const fresh = this.sentImage !== job.image || this.sentTerrain !== job.terrain;
    const transfer: ArrayBuffer[] = [];
    const request: ImageImportRequest = {
      width: job.image.width, height: job.image.height, options: job.options, locale: getLocale(),
      requestId: job.id, sourceId: fresh ? ++this.sourceId : this.sourceId, compactPreview: true,
      nativeContours: !!window.wc2Desktop?.calculateImagePreview
    };
    if (fresh) {
      const takePixels = (image: ImageData): ArrayBuffer => {
        if (image.width * image.height > STREAM_IMAGE_PIXELS) {
          this.transferred.add(image);
          return image.data.buffer as ArrayBuffer;
        }
        return image.data.slice().buffer;
      };
      request.pixels = takePixels(job.image);
      transfer.push(request.pixels);
      if (job.terrain) {
        request.terrain = { width: job.terrain.width, height: job.terrain.height,
          pixels: job.terrain === job.image ? request.pixels : takePixels(job.terrain) };
        if (request.terrain.pixels !== request.pixels) transfer.push(request.terrain.pixels);
      }
    }
    try {
      this.worker.postMessage(request, transfer);
      this.sentImage = job.image; this.sentTerrain = job.terrain;
    } catch (cause) {
      this.fail(cause instanceof Error ? cause : new Error(t("error.workerImageThread")));
    }
  }

  private scheduleDispatch(): void {
    clearTimeout(this.dispatchTimer);
    if (this.regionsPending) return;
    this.dispatchTimer = setTimeout(() => this.dispatch(), this.regions ? 300 : 0);
  }

  private resetTransferredWorker(): void {
    this.worker?.terminate(); this.worker = null;
    this.sentImage = this.sentTerrain = undefined;
    for (const cached of this.files.values()) cached.controller.abort();
    for (const cached of this.urls.values()) cached.controller.abort();
    this.files.clear(); this.urls.clear();
    this.geometry = null; this.packedGeometry = null;
  }

  private fail(error: Error) {
    clearTimeout(this.dispatchTimer);
    this.regions?.dispose();
    for (const job of [this.active, this.queued]) {
      if (!job) continue;
      void window.wc2Desktop?.cancelImagePreview?.(`${this.nativeSession}:${job.id}`);
      job.signal?.removeEventListener("abort", job.abort);
      job.reject(error);
    }
    this.active = this.queued = null;
    if (this.sentImage && this.transferred.has(this.sentImage)
      || this.sentTerrain && this.transferred.has(this.sentTerrain)) this.resetTransferredWorker();
    this.worker?.terminate(); this.worker = null;
    this.sentImage = this.sentTerrain = undefined;
    this.geometry = null;
    this.packedGeometry = null;
  }
}

function abortError() { const error = new Error(t("error.operationCanceled")); error.name = "AbortError"; return error; }
