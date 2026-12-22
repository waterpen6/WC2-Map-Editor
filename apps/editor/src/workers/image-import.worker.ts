import { imageDataToMap, strictImageDataToMap, strictImageDataToRegions, encodeNativeSourceContours, installNativeSourceContours, installSourceContours, prepareNativeDrawing, prepareNativeGeneration, type StrictSourceCache, type ImageImportProgress, type ImageImportResult } from "@wc2/image-import";
import { setLocale, t } from "@wc2/i18n";
import type { ImageImportRequest, ImageImportResponse, ImageImportControl } from "./image-import-protocol";
import { mapContentLayer } from '@wc2/domain';
import { packImageGeometry } from './image-import-geometry';

interface WorkerContext {
  onmessage: ((event: MessageEvent<ImageImportRequest | ImageImportControl>) => void) | null;
  postMessage(message: ImageImportResponse, transfer?: Transferable[]): void;
}

const context = self as unknown as WorkerContext;
let retained: { id: number; image: ImageData; terrain: ImageData | undefined; cache: StrictSourceCache } | null = null;
let pending: { requestId: number; result: ImageImportResult; contours: StrictSourceCache['contours']['last']; nativeGeometry?: ArrayBuffer } | null = null;
let publishedContours: StrictSourceCache['contours']['last'];
let nativePending: { requestId: number; resolve(data: ArrayBuffer): void; reject(error: Error): void } | null = null;

context.onmessage = async (event) => {
  const identity = event.data.requestId === undefined ? {} : { requestId: event.data.requestId };
  try {
    if ('type' in event.data) {
      if (event.data.type === 'native-result') {
        if (nativePending?.requestId !== event.data.requestId) return;
        const waiting = nativePending; nativePending = null;
        if (event.data.data) waiting.resolve(event.data.data); else waiting.reject(new Error(event.data.error || t('error.imageConvert')));
        return;
      }
      if (!pending || event.data.requestId !== pending.requestId) return;
      const finished = pending; pending = null;
      if (event.data.type === 'discard') return;
      const { result, contours } = finished;
      if (finished.nativeGeometry) {
        context.postMessage({ ...identity, ok: true, result, nativeGeometry: finished.nativeGeometry },[result.map.areaIds.buffer,finished.nativeGeometry]);
        return;
      }
      const layer = mapContentLayer(result.map)!;
      const geometry = publishedContours && publishedContours === contours ? 'retained'
        : packImageGeometry(layer.vectorBoundaries, layer.vectorAreaShapes);
      layer.vectorBoundaries=[]; layer.vectorAreaShapes=[];
      context.postMessage({ ...identity, ok: true, result, geometry },
        [result.map.areaIds.buffer, ...(geometry === 'retained' ? [] : [geometry.coordinates.buffer])]);
      publishedContours = contours;
      return;
    }
    const { width, height, pixels, terrain, options, locale, sourceId } = event.data;
    setLocale(locale);
    const image = pixels ? new ImageData(new Uint8ClampedArray(pixels), width, height) : retained && retained.id === sourceId ? retained.image : undefined;
    if (!image || image.width !== width || image.height !== height) throw new Error(t("error.workerImageThread"));
    const terrainImage = !pixels && retained && retained.id === sourceId ? retained.terrain : terrain
      ? new ImageData(new Uint8ClampedArray(terrain.pixels), terrain.width, terrain.height)
      : undefined;
    if (pixels && sourceId !== undefined) retained = { id: sourceId, image, terrain: terrainImage, cache: { fills: {}, contours: { fits: new Map() } } };
    let previousStage: ImageImportProgress["stage"] | undefined;
    let lastProgressAt = 0;
    const onProgress = (progress: ImageImportProgress) => {
      const now = performance.now();
      const completed = progress.completed !== undefined && progress.completed === progress.total;
      if (progress.stage === previousStage && !completed && now - lastProgressAt < 100) return;
      previousStage = progress.stage;
      lastProgressAt = now;
      context.postMessage({ ...identity, type: "progress", progress });
    };
    if (event.data.previewRegionsOnly) {
      const preview = strictImageDataToRegions(image, options, retained!.cache, onProgress);
      context.postMessage({ ...identity, type: 'regions', preview }, [preview.areaIds.buffer, preview.terrain.buffer]);
      return;
    }
    let nativeInput: ArrayBuffer | null = null;
    const generation = event.data.nativeContours && sourceId !== undefined && !terrainImage
      ? options.strictSourceRegions && options.strictSubdivision
        ? prepareNativeGeneration(image, options, retained!.cache, onProgress)
        : prepareNativeDrawing(image, options, retained!.cache) : null;
    if (generation) nativeInput = generation.input;
    const result = generation?.result ?? (options.mode === "smart" && options.strictSourceRegions && sourceId !== undefined
      ? strictImageDataToMap(image, options, onProgress, retained!.cache, event.data.compactPreview,
        event.data.nativeContours ? (map, image, source, labels, ids, cache, immutable) => {
          nativeInput = encodeNativeSourceContours(map, image, source, labels, ids);
          if (!nativeInput) installSourceContours(map, image, source, labels, ids, cache, immutable);
        } : undefined)
      : imageDataToMap(image, options, terrainImage, onProgress));
    let nativeGeometry: ArrayBuffer | undefined;
    if (nativeInput) {
      const data = nativeInput;
      const output = await new Promise<ArrayBuffer>((resolve, reject) => {
        nativePending = { requestId: event.data.requestId!, resolve, reject };
        context.postMessage({ ...identity, type: 'native-contours', data }, [data]);
      });
      const geometry = generation && !event.data.compactPreview ? generation.finish(output) : output;
      if (event.data.compactPreview) nativeGeometry = geometry;
      else installNativeSourceContours(result.map, geometry);
      
      publishedContours = undefined;
    }
    if (event.data.compactPreview && options.mode === 'smart' && (options.strictSourceRegions || nativeGeometry)) {
      pending = { requestId: event.data.requestId!, result, contours: retained?.cache.contours.last,
        ...(nativeGeometry ? { nativeGeometry } : {}) };
      context.postMessage({ ...identity, type: 'ready' });
    } else context.postMessage({ ...identity, ok: true, result }, [result.map.areaIds.buffer]);
  } catch (error) {
    context.postMessage({ ...identity, ok: false, message: error instanceof Error ? error.message : t("error.imageConvert") });
  }
};
