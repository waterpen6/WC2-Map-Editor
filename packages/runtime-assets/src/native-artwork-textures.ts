import type { SourceAsset } from "@wc2/domain";

const samples = new WeakMap<SourceAsset, Promise<ImageData>>();
export function nativeArtworkTexture(asset: SourceAsset): Promise<ImageData> {
  let sample = samples.get(asset);
  if (!sample) {
    sample = (async () => {
      const blob = asset.blob ?? await (await fetch(asset.dataUrl)).blob();
      const bitmap = await createImageBitmap(blob, asset.textureSampling === "source" || asset.textureSampling === "stretch"
        ? undefined : { resizeWidth: 256, resizeHeight: 256, resizeQuality: "high" });
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      try {
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Cannot allocate artwork texture sample");
        context.drawImage(bitmap, 0, 0); return context.getImageData(0, 0, bitmap.width, bitmap.height);
      } finally { bitmap.close(); canvas.width = canvas.height = 0; }
    })();
    samples.set(asset, sample); sample.catch(() => samples.delete(asset));
  }
  return sample;
}
