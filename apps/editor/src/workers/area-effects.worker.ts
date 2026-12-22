import type { AreaEffectOverride, MapArea } from "@wc2/domain";
import { applyAreaEffectsToRaster, type AreaEffectRaster } from "@wc2/render-primitives";

export interface AreaEffectsRequest {
  id: number;
  image: AreaEffectRaster;
  areaIds: Int16Array;
  areas: Record<number, MapArea>;
  override: AreaEffectOverride | null;
}
export type AreaEffectsResponse = { id: number; image: AreaEffectRaster } | { id: number; error: string };

const worker = self as unknown as {
  onmessage: (event: MessageEvent<AreaEffectsRequest>) => void;
  postMessage(message: AreaEffectsResponse, transfer?: Transferable[]): void;
};
worker.onmessage = ({ data }) => {
  try {
    applyAreaEffectsToRaster(data.image, data.areaIds, data.areas, data.override);
    worker.postMessage({ id: data.id, image: data.image }, [data.image.data.buffer as ArrayBuffer]);
  } catch (error) {
    worker.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
