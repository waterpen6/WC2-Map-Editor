import { applyAreaEffectsToRaster, type AreaEffectRaster } from "@wc2/render-primitives";
import type { MapArea } from "@wc2/domain";

const worker = self as unknown as { onmessage: (event: MessageEvent<{ image: AreaEffectRaster; ids: Int16Array; areas: Record<number, MapArea> }>) => void;
  postMessage(value: unknown, transfer?: Transferable[]): void };
worker.onmessage = ({ data }) => {
  try {
    applyAreaEffectsToRaster(data.image, data.ids, data.areas);
    worker.postMessage({ image: data.image }, [data.image.data.buffer as ArrayBuffer]);
  } catch (error) { worker.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
