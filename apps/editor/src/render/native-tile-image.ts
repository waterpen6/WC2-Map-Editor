import type { Point, Rect } from "@wc2/domain";

export function decodeNativeTileImage(data: Uint8Array, width: number, height: number, edge: number, density = 1, mimeType = "image/webp"): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([data.slice()], { type: mimeType }), 6 * density, 6 * density, width * density, height * density, {
    resizeWidth: Math.max(1, Math.ceil(width * edge / 500)),
    resizeHeight: Math.max(1, Math.ceil(height * edge / 500)),
    resizeQuality: "high"
  });
}

export function nativeTileViewportRect(tile: Rect, zoom: number, pan: Point, pixelRatio: number): Rect {
  const snap = (value: number): number => Math.round(value * pixelRatio) / pixelRatio;
  const x = snap(pan.x + tile.x * zoom), y = snap(pan.y + tile.y * zoom);
  return {
    x, y,
    width: snap(pan.x + (tile.x + tile.width) * zoom) - x,
    height: snap(pan.y + (tile.y + tile.height) * zoom) - y
  };
}
