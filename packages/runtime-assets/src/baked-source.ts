import type { MapDocument } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { createCanvas } from "./canvas";
import { throwIfAborted, yieldToBrowser } from "./task-control";
import type { RuntimeAssetFile } from "./types";

 
export async function assembleBakedMap(
  map: MapDocument,
  background: readonly RuntimeAssetFile[],
  signal?: AbortSignal
): Promise<HTMLCanvasElement> {
  throwIfAborted(signal);
  const canvas = createCanvas(map.width, map.height);
  try {
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error(t("error.exportCanvas"));
    const columns = Math.ceil(map.width / 500);
    for (let index = 0; index < background.length; index += 1) {
      throwIfAborted(signal);
      const data = background[index]!.data;
      if (!(data instanceof Blob)) throw new Error("Expected an encoded background tile");
      const image = await createImageBitmap(data);
      try {
        throwIfAborted(signal);
        const x = index % columns * 500;
        const y = Math.floor(index / columns) * 500;
        const width = Math.min(500, map.width - x);
        const height = Math.min(500, map.height - y);
        const density = background[index]!.name.endsWith("@2x.webp") ? 2 : 1;
        context.drawImage(image, 6 * density, 6 * density, width * density, height * density, x, y, width, height);
      } finally {
        image.close();
      }
      if (index % 2 === 1) await yieldToBrowser();
    }
    throwIfAborted(signal);
    return canvas;
  } catch (error) {
    canvas.width = canvas.height = 0;
    throw error;
  }
}
