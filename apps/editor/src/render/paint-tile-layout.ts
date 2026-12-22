import type { Rect } from "@wc2/domain";

export const PAINT_TILE_PIXELS = 384;
export const PAINT_TILE_GUTTER = 26;
export const PAINT_OVERVIEW_PIXELS = 1024 * 1024;

export interface PaintTileAddress {
  key: string;
  level: number;
  x: number;
  y: number;
  scale: number;
  bounds: Rect;
}

export function paintTileLevel(scale: number): number {
  return Math.max(-24, Math.min(5, Math.ceil(Math.log2(Math.max(1e-8, scale)))));
}

export function paintOverviewLevel(width: number, height: number): number {
  return Math.max(-24, Math.min(0, Math.floor(Math.log2(
    Math.sqrt(PAINT_OVERVIEW_PIXELS / Math.max(1, width * height))
  ))));
}

export function paintTilesInRect(rect: Rect, level: number, width: number, height: number): PaintTileAddress[] {
  const scale = 2 ** level;
  const size = PAINT_TILE_PIXELS / scale;
  const left = Math.max(0, rect.x);
  const top = Math.max(0, rect.y);
  const right = Math.min(width, rect.x + rect.width);
  const bottom = Math.min(height, rect.y + rect.height);
  if (right <= left || bottom <= top) return [];
  const tiles: PaintTileAddress[] = [];
  for (let y = Math.floor(top / size); y < Math.ceil(bottom / size); y += 1) {
    for (let x = Math.floor(left / size); x < Math.ceil(right / size); x += 1) {
      tiles.push({ key: `${level}:${x}:${y}`, level, x, y, scale,
        bounds: { x: x * size, y: y * size, width: size, height: size } });
    }
  }
  return tiles;
}

export function paintRectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function expandPaintRect(rect: Rect, padding: number): Rect {
  return { x: rect.x - padding, y: rect.y - padding,
    width: rect.width + padding * 2, height: rect.height + padding * 2 };
}
