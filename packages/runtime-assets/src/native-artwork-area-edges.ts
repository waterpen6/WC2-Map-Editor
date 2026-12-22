import { nativeVisualTransform, nativeVisualBaseline, type MapDocument, type NativeVisualSource, type Rect } from "@wc2/domain";
import { createAreaFillPathFactory } from "@wc2/render-primitives";
import { colorDistance, type NativeArtworkStyle, type Rgb } from "./native-artwork-style";
import { yieldToBrowser } from './task-control';

export function nativeArtworkHasAreaEffects(source: NativeVisualSource): boolean {
  return nativeVisualBaseline(source).areas.some(area => area.effects.contrast !== 1 || area.effects.exposure !== 0);
}

const sourcePaths = new WeakMap<NativeVisualSource, Map<number, Path2D | null>>();



export async function repairNativeAreaEffectEdges(map: MapDocument, pixels: ImageData, mask: Uint8Array, rect: Rect, scale: number, profile: NativeArtworkStyle, signal?: AbortSignal): Promise<void> {
  const source = map.nativeVisuals!, baseline = nativeVisualBaseline(source);
  const areas = new Map(baseline.areas.map(area => [area.id, area]));
  if (!baseline.areas.some(area => area.effects.contrast !== 1 || area.effects.exposure !== 0)) return;
  const { scaleX: sx, scaleY: sy, offsetX: ox, offsetY: oy } = nativeVisualTransform(map), grid = source.gridSize;
  const columns = source.width / grid, rows = source.height / grid;
  const at = (x: number, y: number): number => x < 0 || y < 0 || x >= columns || y >= rows ? -1 : source.areaIds[y * columns + x]!;
  const boundary = new Path2D(); const affected = new Set<number>();
  const add = (a: number, b: number, x: number, y: number, vertical: boolean): void => {
    const left = areas.get(a), right = areas.get(b);
    if (!left || !right || left.terrain !== right.terrain
      || left.effects.contrast === right.effects.contrast && left.effects.exposure === right.effects.exposure) return;
    affected.add(a); affected.add(b);
    boundary.moveTo(x * sx + ox, y * sy + oy); boundary.lineTo((x + (vertical ? 0 : grid)) * sx + ox, (y + (vertical ? grid : 0)) * sy + oy);
  };
  for (let y = Math.max(0, Math.floor((rect.y - oy) / sy / grid)); y < Math.min(rows, Math.ceil((rect.y + rect.height - oy) / sy / grid)); y++) {
    for (let x = Math.max(0, Math.floor((rect.x - ox) / sx / grid)); x < Math.min(columns, Math.ceil((rect.x + rect.width - ox) / sx / grid)); x++) {
      add(at(x, y), at(x + 1, y), (x + 1) * grid, y * grid, true);
      add(at(x, y), at(x, y + 1), x * grid, (y + 1) * grid, false);
    }
  }
  if (!affected.size) return;
  const original = pixels.data.slice();
  const colors = new Map<number, Rgb>();
  const samples = new Map<number, Rgb[]>();
  for (let py = 0; py < pixels.height; py += Math.max(1, Math.round(4 * scale))) for (let px = 0; px < pixels.width; px += Math.max(1, Math.round(4 * scale))) {
    const x = Math.floor((rect.x - ox + (px + .5) / scale) / sx / grid), y = Math.floor((rect.y - oy + (py + .5) / scale) / sy / grid), id = at(x, y);
    if (!affected.has(id) || mask[py * pixels.width + px] || [[-2, 0], [2, 0], [0, -2], [0, 2]].some(([dx, dy]) => at(x + dx!, y + dy!) !== id)) continue;
    const p = (py * pixels.width + px) * 4, color: Rgb = [original[p]!, original[p + 1]!, original[p + 2]!];
    if (colorDistance(color, profile.coast) < 40 || colorDistance(color, profile.border) < 12) continue;
    const list = samples.get(id) ?? []; list.push(color); samples.set(id, list);
  }
  for (const [id, list] of samples) if (list.length >= 4) colors.set(id,
    [0, 1, 2].map(c => list.map(color => color[c]!).sort((a, b) => a - b)[Math.floor(list.length / 2)]!) as unknown as Rgb);
  const originalMap: MapDocument = { ...map, width: source.width, height: source.height, gridSize: grid, wrapX: source.wrapX,
    areaIds: source.areaIds, areas: Object.fromEntries(areas), visualLayers: baseline.visualLayers as MapDocument["visualLayers"] };
  const pathFor = createAreaFillPathFactory(originalMap);
  let paths = sourcePaths.get(source);
  if (!paths) { paths = new Map(); sourcePaths.set(source, paths); }
  const canvas = new OffscreenCanvas(pixels.width, pixels.height);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  try {
    context.setTransform(scale, 0, 0, scale, -rect.x * scale, -rect.y * scale);
    context.strokeStyle = "white"; context.lineWidth = grid * Math.max(sx, sy) * 5; context.lineJoin = "round"; context.stroke(boundary);
    const band = context.getImageData(0, 0, pixels.width, pixels.height).data;
    const candidates: number[] = [];
    for (let i = 0; i < mask.length; i++) if (!mask[i] && band[i * 4 + 3]) candidates.push(i);
    let sliceStart = performance.now();
    for (const [id, color] of colors) {
      if (!paths.has(id)) paths.set(id, pathFor(id));
      const path = paths.get(id); if (!path) continue;
      context.reset(); context.setTransform(scale * sx, 0, 0, scale * sy, (ox - rect.x) * scale, (oy - rect.y) * scale);
      context.fillStyle = "white"; context.fill(path, "evenodd");
      const bounds = areas.get(id)?.bounds;
      const bounded = bounds && bounds.x >= 0 && bounds.x + bounds.width <= source.width;
      const left = bounded ? Math.max(0, Math.floor((bounds.x * sx + ox - rect.x - grid * 2) * scale)) : 0;
      const top = bounded ? Math.max(0, Math.floor((bounds.y * sy + oy - rect.y - grid * 2) * scale)) : 0;
      const right = bounded ? Math.min(pixels.width, Math.ceil(((bounds.x + bounds.width) * sx + ox - rect.x + grid * 2) * scale)) : pixels.width;
      const bottom = bounded ? Math.min(pixels.height, Math.ceil(((bounds.y + bounds.height) * sy + oy - rect.y + grid * 2) * scale)) : pixels.height;
      if (right <= left || bottom <= top) continue;
      const coverage = context.getImageData(left, top, right - left, bottom - top).data;
      for (let cursor = 0; cursor < candidates.length; cursor++) {
        if ((cursor & 4095) === 0 && performance.now() - sliceStart > 6) {
          await yieldToBrowser(); signal?.throwIfAborted(); sliceStart = performance.now();
        }
        const i = candidates[cursor]!;
        const p = i * 4;
        const px = i % pixels.width, py = Math.floor(i / pixels.width);
        if (px < left || px >= right || py < top || py >= bottom) continue;
        const alpha = coverage[((py - top) * (right - left) + px - left) * 4 + 3]!;
        if (!alpha) continue;
        const old: Rgb = [original[p]!, original[p + 1]!, original[p + 2]!];
        
        const light = (offset: number): number => (original[offset]! + original[offset + 1]! + original[offset + 2]!) / 3;
        const step = Math.max(1, Math.round(scale * 2));
        const horizontal = (light((py * pixels.width + Math.max(0, px - step)) * 4) + light((py * pixels.width + Math.min(pixels.width - 1, px + step)) * 4)) / 2;
        const vertical = (light((Math.max(0, py - step) * pixels.width + px) * 4) + light((Math.min(pixels.height - 1, py + step) * pixels.width + px) * 4)) / 2;
        if (Math.max(horizontal, vertical) - light(p) > 3 || colorDistance(old, profile.coast) < 40) continue;
        const gx = (rect.x - ox + (px + .5) / scale) / sx / grid - .5, gy = (rect.y - oy + (py + .5) / scale) / sy / grid - .5;
        const x = Math.floor(gx), y = Math.floor(gy), fx = gx - x, fy = gy - y;
        const corners = [colors.get(at(x, y)), colors.get(at(x + 1, y)), colors.get(at(x, y + 1)), colors.get(at(x + 1, y + 1))];
        if (corners.some(value => !value)) continue;
        const weight = band[p + 3]! * alpha / 65025;
        for (let c = 0; c < 3; c++) {
          const mixed = (corners[0]![c]! * (1 - fx) + corners[1]![c]! * fx) * (1 - fy)
            + (corners[2]![c]! * (1 - fx) + corners[3]![c]! * fx) * fy;
          pixels.data[p + c] = pixels.data[p + c]! + (color[c]! - mixed) * weight;
        }
      }
    }
  } finally { canvas.width = canvas.height = 0; }
}
