import type { MapStyle, Point } from '@wc2/domain';
import type { ImageRegionPreview } from '../workers/image-import-protocol';
import { renderPixelRatio } from './render-pixel-ratio';

export class ImageRegionPreviewRenderer {
  private source: ImageRegionPreview | null = null;
  private pixels: OffscreenCanvas | null = null;
  private paletteKey = '';

  draw(canvas: HTMLCanvasElement, preview: ImageRegionPreview, zoom: number, pan: Point,
    viewport: { width: number; height: number }, style: MapStyle): void {
    const colors = [style.oceanColor, style.landColor, style.seaBorderColor, style.borderColor];
    const paletteKey = colors.join('|');
    if (this.source !== preview || this.paletteKey !== paletteKey) {
      this.pixels = new OffscreenCanvas(preview.columns, preview.rows);
      const context = this.pixels.getContext('2d')!;
      const image = context.createImageData(preview.columns, preview.rows);
      const palette = new OffscreenCanvas(4, 1).getContext('2d', { willReadFrequently: true })!;
      colors.forEach((color, i) => { palette.fillStyle = color; palette.fillRect(i, 0, 1, 1); });
      const rgb = palette.getImageData(0, 0, 4, 1).data;
      const colorsRgba = new Uint8ClampedArray(16);
      for (let fill = 0; fill < 2; fill++) {
        for (let c = 0; c < 3; c++) {
          colorsRgba[fill * 4 + c] = rgb[fill * 4 + c]!;
          colorsRgba[(fill + 2) * 4 + c] = Math.round(rgb[fill * 4 + c]! * .35 + rgb[(fill + 2) * 4 + c]! * .65);
        }
        colorsRgba[fill * 4 + 3] = colorsRgba[(fill + 2) * 4 + 3] = 255;
      }
      const packedColors = new Uint32Array(colorsRgba.buffer), pixels = new Uint32Array(image.data.buffer);
      for (let i = 0; i < preview.areaIds.length; i++) {
        const id = preview.areaIds[i]!;
        if (id < 0) continue;
        const edge = i % preview.columns + 1 < preview.columns && preview.areaIds[i + 1] !== id
          || i + preview.columns < preview.areaIds.length && preview.areaIds[i + preview.columns] !== id;
        pixels[i] = packedColors[preview.terrain[id]! + (edge ? 2 : 0)]!;
      }
      context.putImageData(image, 0, 0);
      this.source = preview;
      this.paletteKey = paletteKey;
    }
    const dpr = renderPixelRatio(viewport.width, viewport.height, 2 * 1024 * 1024);
    canvas.width = Math.max(1, Math.round(viewport.width * dpr));
    canvas.height = Math.max(1, Math.round(viewport.height * dpr));
    canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
    const context = canvas.getContext('2d')!;
    context.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * pan.x, dpr * pan.y);
    context.imageSmoothingEnabled = true;
    context.drawImage(this.pixels!, 0, 0, preview.width, preview.height);
    canvas.dataset.minimum = String(preview.minimum);
    canvas.dataset.tolerance = String(preview.tolerance);
  }

  dispose(): void {
    if (this.pixels) this.pixels.width = this.pixels.height = 0;
    this.pixels = null; this.source = null;
  }
}
