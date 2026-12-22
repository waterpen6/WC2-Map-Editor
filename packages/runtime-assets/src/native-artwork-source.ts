import { nativeVisualTransform, type MapDocument, type Rect } from '@wc2/domain';
import { withNativeArtworkImage } from './native-artwork-images';

export async function drawNativeArtworkSource(context: OffscreenCanvasRenderingContext2D, map: MapDocument,
  rect: Rect, scale: number, signal?: AbortSignal): Promise<void> {
  const source = map.nativeVisuals!;
  const files = new Map(source.files.map(file => [file.name, file]));
  const { scaleX: rx, scaleY: ry, offsetX: ox, offsetY: oy } = nativeVisualTransform(map);
  if (source.canvasBounds) { context.fillStyle = map.style.oceanColor; context.fillRect(0, 0, context.canvas.width, context.canvas.height); }
  const columns = Math.ceil(source.width / 500), rows = Math.ceil(source.height / 500);
  const top = Math.max(0, Math.floor((rect.y - oy) / ry / 500));
  const bottom = Math.min(rows, Math.ceil((rect.y + rect.height - oy) / ry / 500));
  const first = source.wrapX && !source.canvasBounds ? Math.floor(rect.x / map.width) : 0;
  const last = source.wrapX && !source.canvasBounds ? Math.floor((rect.x + rect.width - .001) / map.width) : 0;
  for (let wrap = first; wrap <= last; wrap++) {
    const shift = wrap * source.width;
    const left = Math.max(0, Math.floor(((rect.x - ox) / rx - shift) / 500));
    const right = Math.min(columns, Math.ceil(((rect.x + rect.width - ox) / rx - shift) / 500));
    for (let row = top; row < bottom; row++) for (let column = left; column < right; column++) {
      signal?.throwIfAborted();
      const name = `map${source.mapId}_${row * columns + column + 1}`;
      const file = files.get(`${name}@2x.webp`) ?? files.get(`${name}@2x.png`) ?? files.get(`${name}.webp`) ?? files.get(`${name}.png`);
      if (!file) throw new Error(`Missing native artwork tile ${name}`);
      await withNativeArtworkImage(file, bitmap => {
        const density = file.name.includes('@2x') ? 2 : 1;
        if (bitmap.width !== 512 * density || bitmap.height !== 512 * density) throw new Error('Invalid native artwork tile dimensions');
        const width = Math.min(500, source.width - column * 500), height = Math.min(500, source.height - row * 500);
        context.drawImage(bitmap, 6 * density, 6 * density, width * density, height * density,
          ((column * 500 + shift) * rx + ox - rect.x) * scale, (row * 500 * ry + oy - rect.y) * scale, width * rx * scale, height * ry * scale);
      });
    }
  }
}
