import { nativeVisualBaseline, isDefaultAreaEffects, needsNativeBoundaryUpgrade, type AreaEffectOverride, type AreaEffects, type MapArea, type MapDocument, type Rect } from '@wc2/domain';
import { unchangedNativeAreaIds, readNativeAtlasFrames } from './native-artwork-atlas';
import { drawNativeArtworkSource } from './native-artwork-source';
import { withNativeArtworkImage } from './native-artwork-images';
import { nativeArtworkObjectMask } from './native-artwork-repair';
import { nativeArtworkEffects } from './native-artwork-effects';



export async function renderNativeEffectTile(map: MapDocument, index: number, edge: number,
  equivalent: (left: AreaEffects, right: AreaEffects, grid: number, scale: number) => boolean,
  override?: AreaEffectOverride | null, signal?: AbortSignal, workingBytes = 64 * 1024 * 1024): Promise<ImageBitmap | null> {
  const source = map.nativeVisuals!, baseline = nativeVisualBaseline(source);
  const scale = edge / 500, columns = Math.ceil(map.width / 500);
  const x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
  const width = Math.min(500, map.width - x), height = Math.min(500, map.height - y);
  const inset = Math.ceil(128 * scale) / scale;
  const rect = { x: x - inset, y: y - inset, width: width + inset * 2, height: height + inset * 2 };
  if (Math.ceil(rect.width * scale) * Math.ceil(rect.height * scale) * 24 > workingBytes) return null;
  const intersects = (a: Rect, b: Rect) => a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
  const original = new Map(baseline.areas.map(area => [area.id, area]));
  const mapping = unchangedNativeAreaIds(map), frames = readNativeAtlasFrames(source);
  const active: Record<number, MapArea> = {};
  const candidates: Array<{ area: MapArea; frame: NonNullable<ReturnType<typeof frames.get>>; bounds: Rect }> = [];
  for (const area of Object.values(map.areas)) {
    const beforeId = mapping.get(area.id), before = beforeId === undefined ? undefined : original.get(beforeId);
    const frame = beforeId === undefined ? undefined : frames.get(beforeId);
    if (!before || !frame) {
      if (intersects(area.bounds, rect)) return null;
      continue;
    }
    const density = frame.renderScale ?? 1;
    const bounds = { x: before.bounds.x - (frame.refx ?? 0) * density,
      y: before.bounds.y - (frame.refy ?? 0) * density, width: frame.width * density, height: frame.height * density };
    let visible = false;
    for (const shift of map.wrapX ? [-map.width, 0, map.width] : [0]) {
      const shifted = { ...bounds, x: bounds.x + shift };
      if (intersects(shifted, rect)) { candidates.push({ area, frame, bounds: shifted }); visible = true; }
    }
    if (!visible) continue;
    const effects = override?.targetAreaIds.has(area.id) ? { ...area.effects, [override.key]: override.value } : area.effects;
    if (equivalent(effects, before.effects, map.gridSize, scale)) continue;
    
    if (!isDefaultAreaEffects(before.effects)) return null;
    active[area.id] = { ...area, effects };
  }
  const outputWidth = Math.max(1, Math.round(width * scale)), outputHeight = Math.max(1, Math.round(height * scale));
  if (!Object.keys(active).length) {
    const canvas = new OffscreenCanvas(outputWidth, outputHeight);
    try {
      await drawNativeArtworkSource(canvas.getContext('2d')!, map, { x, y, width, height }, scale, signal);
      return canvas.transferToImageBitmap();
    } finally { canvas.width = canvas.height = 0; }
  }
  
  
  if (needsNativeBoundaryUpgrade(source)) return null;
  const canvas = new OffscreenCanvas(Math.ceil(rect.width * scale), Math.ceil(rect.height * scale));
  const mask = new OffscreenCanvas(canvas.width, canvas.height);
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true })!, maskContext = mask.getContext('2d', { willReadFrequently: true })!;
    await drawNativeArtworkSource(context, map, rect, scale, signal);
    const image = context.getImageData(0, 0, canvas.width, canvas.height), retained = image.data.slice();
    const owners = new Int16Array(canvas.width * canvas.height); owners.fill(-1);
    const coverage = new Uint8Array(owners.length);
    const files = new Map(source.files.map(file => [file.name, file]));
    for (const { area, frame, bounds } of candidates) {
      signal?.throwIfAborted();
      const file = files.get(frame.file);
      if (!file) throw new Error(`Missing native atlas ${frame.file}`);
      maskContext.clearRect(0, 0, mask.width, mask.height);
      await withNativeArtworkImage(file, bitmap => {
        const density = file.name.includes('@2x') ? 2 : 1;
        if ((frame.x + frame.width) * density > bitmap.width || (frame.y + frame.height) * density > bitmap.height) throw new Error(`Native atlas frame out of bounds: ${frame.id}`);
        maskContext.drawImage(bitmap, frame.x * density, frame.y * density, frame.width * density, frame.height * density,
          (bounds.x - rect.x) * scale, (bounds.y - rect.y) * scale, bounds.width * scale, bounds.height * scale);
      });
      const left = Math.max(0, Math.floor((bounds.x - rect.x) * scale)), top = Math.max(0, Math.floor((bounds.y - rect.y) * scale));
      const right = Math.min(canvas.width, Math.ceil((bounds.x + bounds.width - rect.x) * scale));
      const bottom = Math.min(canvas.height, Math.ceil((bounds.y + bounds.height - rect.y) * scale));
      if (right <= left || bottom <= top) continue;
      const pixels = maskContext.getImageData(left, top, right - left, bottom - top).data;
      for (let py = top; py < bottom; py++) for (let px = left; px < right; px++) {
        const at = py * canvas.width + px, alpha = pixels[((py - top) * (right - left) + px - left) * 4 + 3]!;
        if (alpha > coverage[at]!) { coverage[at] = alpha; owners[at] = area.id; }
      }
    }
    const protectedPixels = await nativeArtworkObjectMask(map, rect, scale, canvas.width, canvas.height);
    const applied = Uint8Array.from(owners, id => active[id] ? 1 : 0);
    const filtered = await nativeArtworkEffects({ ...image,
      data: image.data, width: image.width, height: image.height,
      coordinates: { x: rect.x / map.gridSize, y: rect.y / map.gridSize, step: 1 / scale / map.gridSize, gridSize: map.gridSize } }, owners, active);
    for (let i = 0; i < coverage.length; i++) {
      const weight = applied[i] && !protectedPixels[i] ? coverage[i]! / 255 : 0;
      for (let c = 0; c < 4; c++) filtered.data[i * 4 + c] = retained[i * 4 + c]! * (1 - weight) + filtered.data[i * 4 + c]! * weight;
    }
    context.putImageData(new ImageData(filtered.data as Uint8ClampedArray<ArrayBuffer>, canvas.width, canvas.height), 0, 0);
    signal?.throwIfAborted();
    return await createImageBitmap(canvas, Math.round(inset * scale), Math.round(inset * scale), outputWidth, outputHeight);
  } finally { canvas.width = canvas.height = mask.width = mask.height = 0; }
}
