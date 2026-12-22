import { nativeVisualChangeReason, nativeVisualOverlays, needsNativeBoundaryUpgrade, type MapDocument, type Rect } from "@wc2/domain";
import { annotationBounds, mapLabelBounds } from "@wc2/render-primitives";
import { t } from "@wc2/i18n";
import { canvasToBlob, createCanvas } from "./canvas";
import { drawObjects } from "./render-tile";
import { throwIfAborted, yieldToBrowser } from "./task-control";
import type { RuntimeAssetBundle, RuntimeAssetFile, RuntimeAssetOptions } from "./types";
import { publishRuntimeFile } from "./types";
import { nativeArtworkHasEdits } from "./native-artwork";
import { exportNativeArtworkEdits } from "./native-artwork-export";
import { transformNativeAnnotationXml } from "./native-artwork-annotations";

export async function preserveNativeVisuals(map: MapDocument,
  annotationImages: ReadonlyMap<string, CanvasImageSource>, options: RuntimeAssetOptions): Promise<RuntimeAssetBundle> {
  if (nativeVisualChangeReason(map)) throw new Error(t("error.nativeVisualEditUnsupported"));
  if (needsNativeBoundaryUpgrade(map.nativeVisuals) || nativeArtworkHasEdits(map)) return exportNativeArtworkEdits(map, annotationImages, options);
  const source = map.nativeVisuals!;
  const overlay = nativeVisualOverlays(map);
  const objects: Rect[] = [
    ...(map.layers.labels ? overlay.labels.filter(item => item.visible && item.text && item.opacity > 0).map(mapLabelBounds) : []),
    ...(map.layers.annotations ? overlay.annotations.filter(item => item.visible && item.opacity > 0).map(annotationBounds) : [])
  ];
  const files: RuntimeAssetFile[] = [];
  const columns = Math.ceil(map.width / 500);
  const tilePattern = new RegExp(`^map${source.mapId}_([0-9]+)(@2x)?\\.(webp|png)$`);
  for (const [fileIndex, file] of source.files.entries()) {
    throwIfAborted(options.signal);
    let name = file.name.replace(new RegExp(`^(map|m)${source.mapId}_`), `$1${map.mapId}_`)
      .replace(`mapannotations${source.mapId}.xml`, `mapannotations${map.mapId}.xml`);
    const match = file.name.match(tilePattern);
    const sourceSize = match?.[2] ? 1024 : 512;
    const textureSize = options.backgroundTextureSize ?? sourceSize;
    if (textureSize !== 512 && textureSize !== 1024) throw new Error("Invalid background texture size");
    const index = Number(match?.[1]) - 1;
    const tile = { x: index % columns * 500, y: Math.floor(index / columns) * 500,
      width: Math.min(500, map.width - index % columns * 500),
      height: Math.min(500, map.height - Math.floor(index / columns) * 500), inset: 6 };
    const needsRender = Boolean(match && (textureSize !== sourceSize || objects.some(bounds => intersects(bounds, tile))));
    if (match && needsRender) name = `map${map.mapId}_${match[1]}${textureSize === 1024 ? "@2x" : ""}.webp`;
    if (!match || !needsRender) {
      const data = file.name === `mapannotations${source.mapId}.xml`
        ? transformNativeAnnotationXml(file.data, source, map)
        : name !== file.name && file.name.endsWith(".xml")
        ? new TextEncoder().encode(new TextDecoder("utf-8", { fatal: true }).decode(file.data)
          .replaceAll(`m${source.mapId}_zone`, `m${map.mapId}_zone`))
        : file.data;
      files.push({ name, data });
    } else {
      const mime = file.name.endsWith(".png") ? "image/png" : "image/webp";
      const image = await createImageBitmap(new Blob([file.data.slice()], { type: mime }));
      const canvas = createCanvas(textureSize, textureSize);
      try {
        if (image.width !== sourceSize || image.height !== sourceSize) throw new Error(t("error.nativeVisualSourceInvalid"));
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error(t("error.backgroundCanvas"));
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, textureSize, textureSize);
        context.save();
        context.scale(textureSize / 512, textureSize / 512);
        context.beginPath();
        context.rect(6, 6, tile.width, tile.height);
        context.clip();
        drawObjects(context, overlay, tile, annotationImages, "above");
        context.restore();
        files.push({ name, data: await canvasToBlob(canvas, "image/webp", options.webpEncoder) });
      } finally { image.close(); canvas.width = 0; canvas.height = 0; }
    }
    await publishRuntimeFile(files[files.length - 1]!, options);
    options.onProgress?.({ phase: "background", completed: fileIndex + 1, total: source.files.length,
      message: t("operation.backgroundTile", { current: fileIndex + 1, total: source.files.length }) });
    if (fileIndex % 16 === 0) await yieldToBrowser();
  }
  return { files };
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}
