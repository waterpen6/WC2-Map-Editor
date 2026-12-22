import type { Ref } from "vue";
import type { MapDocument } from "@wc2/domain";
import { useMapTextureImage } from "./use-map-texture-image";

export function useMapOceanTexture(map: Readonly<Ref<MapDocument>>, scheduleDraw: () => void) {
  return useMapTextureImage(() => map.value.oceanTexture?.dataUrl ?? "", scheduleDraw);
}
