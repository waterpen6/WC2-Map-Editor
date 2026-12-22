import type { ImageTextureTerrain, ImageVisualLayer, MapDocument, Rect } from "./types";

export function imageLayerBounds(layer: ImageVisualLayer, map: Pick<MapDocument, "width" | "height">): Rect {
  return layer.bounds ?? { x: 0, y: 0, width: map.width, height: map.height };
}

export function assertImageLayerBounds(value: unknown): asserts value is Rect {
  const rect = value as Rect | null;
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(item => typeof item === "number" && Number.isFinite(item))
    || rect.width <= 0 || rect.height <= 0) throw new Error("图片图层的位置或尺寸无效。");
}

export function textureImageLayers(map: MapDocument): ImageVisualLayer[] {
  return map.layers.background ? map.visualLayers.filter((layer): layer is ImageVisualLayer =>
    layer.kind === "image" && layer.texture === true && layer.visible && layer.opacity > 0) : [];
}

export function assertImageTextureTerrain(value: unknown): asserts value is ImageTextureTerrain {
  if (value !== "land" && value !== "sea" && value !== "both") throw new Error("图片纹理作用范围无效。");
}
