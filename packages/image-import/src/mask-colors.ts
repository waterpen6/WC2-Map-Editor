import { colorAt, colorKey } from "./color-analysis";
import { MAX_IMAGE_COLOR_TOLERANCE } from '@wc2/domain';
import type { Rgb, RgbSource } from "./types";

interface ColorEntry {
  key: number;
  color: Rgb;
  count: number;
}

interface KdNode {
  paletteId: number;
  axis: 0 | 1 | 2;
  left: KdNode | null;
  right: KdNode | null;
}

export function buildMaskSourceIds(
  colors: RgbSource,
  transparentThreshold: number,
  maximumColors: number,
  tolerance: number
): { ids: Int32Array; palette: Rgb[] } {
  const entriesByKey = new Map<number, ColorEntry>();
  for (const color of colors) {
    if (color.a <= transparentThreshold) continue;
    const key = colorKey(color);
    const entry = entriesByKey.get(key);
    if (entry) entry.count += 1;
    else entriesByKey.set(key, {
      key,
      color: { r: Math.round(color.r), g: Math.round(color.g), b: Math.round(color.b), a: Math.round(color.a) },
      count: 1
    });
  }

  const entries = [...entriesByKey.values()]
    .sort((left, right) => right.count - left.count || left.key - right.key);
  const limit = Math.max(1, Math.floor(maximumColors));
  const radius = Math.max(0, Math.min(MAX_IMAGE_COLOR_TOLERANCE, tolerance));
  const palette = selectPalette(entries, limit, radius);
  const tree = buildKdTree(palette.map((_, paletteId) => paletteId), palette, 0);
  const sourceByKey = new Map<number, number>();
  for (const entry of entries) sourceByKey.set(entry.key, nearestPaletteId(entry.color, palette, tree));

  const ids = new Int32Array(colors.length);
  ids.fill(-1);
  for (let index = 0; index < colors.length; index += 1) {
    const color = colorAt(colors, index);
    if (color.a > transparentThreshold) ids[index] = sourceByKey.get(colorKey(color)) ?? -1;
  }
  return { ids, palette };
}

function selectPalette(entries: readonly ColorEntry[], limit: number, tolerance: number): Rgb[] {
  if (!entries.length) return [];
  const palette: Rgb[] = [];
  const buckets = new Map<string, number[]>();
  const bucketSize = Math.max(1, Math.ceil(tolerance));
  const toleranceSquared = tolerance * tolerance;
  for (const entry of entries) {
    if (palette.length >= limit) break;
    if (toleranceSquared > 0 && hasNearbyColor(entry.color, palette, buckets, bucketSize, toleranceSquared)) continue;
    const paletteId = palette.length;
    palette.push(entry.color);
    const key = bucketKey(entry.color, bucketSize);
    const bucket = buckets.get(key) ?? [];
    bucket.push(paletteId);
    buckets.set(key, bucket);
  }
  return palette;
}

function hasNearbyColor(
  color: Rgb,
  palette: readonly Rgb[],
  buckets: ReadonlyMap<string, readonly number[]>,
  bucketSize: number,
  toleranceSquared: number
): boolean {
  const x = Math.floor(color.r / bucketSize);
  const y = Math.floor(color.g / bucketSize);
  const z = Math.floor(color.b / bucketSize);
  for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
    for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
      for (let offsetZ = -1; offsetZ <= 1; offsetZ += 1) {
        const candidates = buckets.get(`${x + offsetX}:${y + offsetY}:${z + offsetZ}`) ?? [];
        for (const paletteId of candidates) {
          if (colorDistanceSquared(color, palette[paletteId]!) <= toleranceSquared) return true;
        }
      }
    }
  }
  return false;
}

function bucketKey(color: Rgb, bucketSize: number): string {
  return `${Math.floor(color.r / bucketSize)}:${Math.floor(color.g / bucketSize)}:${Math.floor(color.b / bucketSize)}`;
}

function buildKdTree(paletteIds: number[], palette: readonly Rgb[], depth: number): KdNode | null {
  if (!paletteIds.length) return null;
  const axis = (depth % 3) as 0 | 1 | 2;
  paletteIds.sort((left, right) => channel(palette[left]!, axis) - channel(palette[right]!, axis) || left - right);
  const middle = Math.floor(paletteIds.length / 2);
  return {
    paletteId: paletteIds[middle]!,
    axis,
    left: buildKdTree(paletteIds.slice(0, middle), palette, depth + 1),
    right: buildKdTree(paletteIds.slice(middle + 1), palette, depth + 1)
  };
}

function nearestPaletteId(color: Rgb, palette: readonly Rgb[], root: KdNode | null): number {
  if (!root || !palette.length) return -1;
  let bestId = root.paletteId;
  let bestDistance = colorDistanceSquared(color, palette[bestId]!);
  const visit = (node: KdNode | null): void => {
    if (!node) return;
    const candidate = palette[node.paletteId]!;
    const distance = colorDistanceSquared(color, candidate);
    if (distance < bestDistance || (distance === bestDistance && node.paletteId < bestId)) {
      bestDistance = distance;
      bestId = node.paletteId;
    }
    const delta = channel(color, node.axis) - channel(candidate, node.axis);
    const near = delta <= 0 ? node.left : node.right;
    const far = delta <= 0 ? node.right : node.left;
    visit(near);
    if (delta * delta <= bestDistance) visit(far);
  };
  visit(root);
  return bestId;
}

function channel(color: Rgb, axis: 0 | 1 | 2): number {
  return axis === 0 ? color.r : axis === 1 ? color.g : color.b;
}

function colorDistanceSquared(left: Rgb, right: Rgb): number {
  const red = left.r - right.r;
  const green = left.g - right.g;
  const blue = left.b - right.b;
  return red * red + green * green + blue * blue;
}
