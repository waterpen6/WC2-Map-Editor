export interface FlagRect { x: number; y: number; width: number; height: number }
export interface FlagPoint { x: number; y: number }
export interface FlagSprite { width: number; height: number; referenceX: number; referenceY: number }
export interface FlagPlacement { position: FlagPoint; scale: number }

export const FLAG_EDGE_MARGIN = 8;
export const FLAG_ARMY_GAP = 4;
export const MAX_FLAG_REGIONS = 32;
export const FLAG_WIDTH = 32.5;
export const FLAG_HEIGHT = 57.5;

export function uniformFlagSprite(sprite: FlagSprite): FlagSprite {
  return { width: FLAG_WIDTH, height: FLAG_HEIGHT,
    referenceX: sprite.referenceX * FLAG_WIDTH / sprite.width,
    referenceY: sprite.referenceY * FLAG_HEIGHT / sprite.height };
}

export function flagPlacementBounds(region: FlagRect, sprite: FlagSprite, scale: number): FlagRect {
  const bounds = spriteBounds(region, uniformFlagSprite(sprite), scale);
  return { ...bounds, width: bounds.width + region.width, height: bounds.height + region.height };
}

export function intersects(a: FlagRect, b: FlagRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
}

function contains(a: FlagRect, b: FlagRect): boolean {
  return a.x <= b.x && a.y <= b.y
    && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;
}

function retainRegion(regions: FlagRect[], rect: FlagRect, limit = MAX_FLAG_REGIONS): void {
  if (rect.width <= 0 || rect.height <= 0 || regions.some(r => contains(r, rect))) return;
  for (let i = regions.length - 1; i >= 0; --i) if (contains(rect, regions[i]!)) regions.splice(i, 1);
  if (regions.length < limit) { regions.push(rect); return; }
  let smallest = 0;
  for (let i = 1; i < regions.length; ++i)
    if (regions[i]!.width * regions[i]!.height < regions[smallest]!.width * regions[smallest]!.height) smallest = i;
  if (rect.width * rect.height > regions[smallest]!.width * regions[smallest]!.height) regions[smallest] = rect;
}


export function buildFlagRegions(
  cells: ArrayLike<number>, columns: number, rows: number, gridSize: number
): Map<number, FlagRect[]> {
  const result = new Map<number, FlagRect[]>();
  const narrowFallback = new Map<number, FlagRect>();
  const heights = new Uint32Array(columns);
  const stackX = new Uint32Array(columns);
  const stackH = new Uint32Array(columns);
  const margin = Math.max(FLAG_EDGE_MARGIN, gridSize);
  for (let y = 0; y < rows; ++y) {
    const offset = y * columns;
    for (let x = 0; x < columns; ++x) {
      const id = cells[offset + x]!;
      heights[x] = id < 0 ? 0 : y > 0 && cells[offset - columns + x] === id ? heights[x]! + 1 : 1;
    }
    let left = 0;
    while (left < columns) {
      const id = cells[offset + left]!;
      let right = left + 1;
      while (right < columns && cells[offset + right] === id) ++right;
      if (id >= 0) {
        if (!narrowFallback.has(id)) narrowFallback.set(id, {
          x: left * gridSize + gridSize / 4, y: y * gridSize + gridSize / 4,
          width: gridSize / 2, height: gridSize / 2
        });
        let size = 0;
        for (let x = left; x <= right; ++x) {
          const height = x < right ? heights[x]! : 0;
          let start = x;
          while (size > 0 && stackH[size - 1]! > height) {
            --size;
            start = stackX[size]!;
            const rect = { x: start * gridSize + margin, y: (y + 1 - stackH[size]!) * gridSize + margin,
              width: (x - start) * gridSize - margin * 2, height: stackH[size]! * gridSize - margin * 2 };
            if (rect.width > 0 && rect.height > 0) {
              let regions = result.get(id);
              if (!regions) { regions = []; result.set(id, regions); }
              retainRegion(regions, rect);
            }
          }
          if (height > 0 && (size === 0 || stackH[size - 1]! < height)) {
            stackX[size] = start; stackH[size] = height; ++size;
          }
        }
      }
      left = right;
    }
  }
  
  for (const [id, rect] of narrowFallback) if (!result.has(id)) result.set(id, [rect]);
  return result;
}

export function spriteBounds(position: FlagPoint, sprite: FlagSprite, scaleX: number, scaleY = scaleX): FlagRect {
  const x0 = position.x - sprite.referenceX * scaleX;
  const x1 = position.x + (sprite.width - sprite.referenceX) * scaleX;
  const y0 = position.y - sprite.referenceY * scaleY;
  const y1 = position.y + (sprite.height - sprite.referenceY) * scaleY;
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

export function placeFlag(
  regions: readonly FlagRect[], sprite: FlagSprite, preferred: FlagPoint,
  desiredScale: number, obstacles: readonly FlagRect[]
): FlagPlacement | null {
  if (!(sprite.width > 0 && sprite.height > 0 && desiredScale > 0)) return null;
  const footprint = spriteBounds({ x: 0, y: 0 }, uniformFlagSprite(sprite), desiredScale);
  let best: FlagPlacement | null = null;
  let bestDistance = Infinity;
  
  const blocks = obstacles.map(obstacle => ({
    x: obstacle.x - FLAG_ARMY_GAP - footprint.x - footprint.width,
    y: obstacle.y - FLAG_ARMY_GAP - footprint.y - footprint.height,
    width: obstacle.width + FLAG_ARMY_GAP * 2 + footprint.width,
    height: obstacle.height + FLAG_ARMY_GAP * 2 + footprint.height }))
    .sort((a, b) => a.x - b.x || a.y - b.y || a.width - b.width || a.height - b.height);
  for (const region of regions) {
    let free: FlagRect[] = [region];
    for (const block of blocks) {
      const next: FlagRect[] = [];
      for (const rect of free) {
        if (!intersects(rect, block)) { retainRegion(next, rect); continue; }
        const right = rect.x + rect.width, bottom = rect.y + rect.height;
        retainRegion(next, { ...rect, width: block.x - rect.x });
        retainRegion(next, { ...rect, x: block.x + block.width, width: right - block.x - block.width });
        retainRegion(next, { ...rect, height: block.y - rect.y });
        retainRegion(next, { ...rect, y: block.y + block.height, height: bottom - block.y - block.height });
      }
      free = next;
      if (!free.length) break;
    }
    for (const rect of free) {
      const x = Math.max(rect.x, Math.min(preferred.x, rect.x + rect.width));
      const y = Math.max(rect.y, Math.min(preferred.y, rect.y + rect.height));
      const distance = (x - preferred.x) ** 2 + (y - preferred.y) ** 2;
      if (!best || distance < bestDistance) {
        best = { position: { x, y }, scale: desiredScale }; bestDistance = distance;
      }
    }
  }
  return best;
}

export class FlagObstacleIndex {
  private readonly buckets = new Map<string, FlagRect[]>();
  private readonly large: FlagRect[] = [];
  private readonly all: FlagRect[] = [];
  private readonly cellSize = 128;

  add(rect: FlagRect): void {
    this.all.push(rect);
    const [left, top, right, bottom] = this.cells(rect);
    if ((right - left + 1) * (bottom - top + 1) > 256) { this.large.push(rect); return; }
    for (let y = top; y <= bottom; ++y) for (let x = left; x <= right; ++x) {
      const key = `${x}:${y}`;
      const bucket = this.buckets.get(key);
      if (bucket) bucket.push(rect); else this.buckets.set(key, [rect]);
    }
  }

  query(regions: readonly FlagRect[]): FlagRect[] {
    const found = new Set<FlagRect>();
    for (const rect of regions) {
      const padded = { x: rect.x - FLAG_ARMY_GAP, y: rect.y - FLAG_ARMY_GAP,
        width: rect.width + FLAG_ARMY_GAP * 2, height: rect.height + FLAG_ARMY_GAP * 2 };
      const [left, top, right, bottom] = this.cells(padded);
      if ((right - left + 1) * (bottom - top + 1) > 256) {
        for (const item of this.all) if (intersects(padded, item)) found.add(item);
      } else {
        for (let y = top; y <= bottom; ++y) for (let x = left; x <= right; ++x)
          for (const item of this.buckets.get(`${x}:${y}`) ?? []) if (intersects(padded, item)) found.add(item);
        for (const item of this.large) if (intersects(padded, item)) found.add(item);
      }
    }
    return [...found].sort((a, b) => a.x - b.x || a.y - b.y || a.width - b.width || a.height - b.height);
  }

  private cells(rect: FlagRect): [number, number, number, number] {
    return [Math.floor(rect.x / this.cellSize), Math.floor(rect.y / this.cellSize),
      Math.floor((rect.x + rect.width) / this.cellSize), Math.floor((rect.y + rect.height) / this.cellSize)];
  }
}
