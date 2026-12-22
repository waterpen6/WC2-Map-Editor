import type { MapDocument } from "@wc2/domain";
import type { RuntimeMapTileBounds } from "@wc2/runtime-assets";

const TILE_EDGE = 512;
const TILE_BYTES = TILE_EDGE * TILE_EDGE * 4;

 
export class ExportTerrainCache {
  private readonly tiles = new Map<number, HTMLCanvasElement>();
  private budget = 16 * 1024 * 1024;
  hits = 0;
  misses = 0;

  constructor(
    private readonly map: MapDocument,
    private readonly paint: (context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds) => void
  ) {}

  setBudget(bytes: number): void {
    this.budget = Math.max(0, Math.floor(bytes));
    this.trim();
  }

  get bytes(): number { return this.tiles.size * TILE_BYTES; }

  draw(context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds): boolean {
    const transform = context.getTransform();
    if (this.budget < TILE_BYTES || transform.a !== 1 || transform.d !== 1 || transform.b !== 0 || transform.c !== 0
      || ![bounds.x, bounds.y, bounds.width, bounds.height, bounds.inset, transform.e, transform.f].every(Number.isInteger)) return false;
    const columns = Math.ceil(this.map.width / TILE_EDGE);
    const right = Math.min(this.map.width, bounds.x + bounds.width);
    const bottom = Math.min(this.map.height, bounds.y + bounds.height);
    const smoothing = context.imageSmoothingEnabled;
    
    
    context.imageSmoothingEnabled = false;
    try {
    for (let y = Math.max(0, Math.floor(bounds.y / TILE_EDGE) * TILE_EDGE); y < bottom; y += TILE_EDGE) {
      for (let x = Math.max(0, Math.floor(bounds.x / TILE_EDGE) * TILE_EDGE); x < right; x += TILE_EDGE) {
        const key = y / TILE_EDGE * columns + x / TILE_EDGE;
        let tile = this.tiles.get(key);
        if (tile) {
          this.hits += 1;
          this.tiles.delete(key);
          this.tiles.set(key, tile);
        } else {
          this.misses += 1;
          this.trim(TILE_BYTES);
          tile = document.createElement("canvas");
          tile.width = tile.height = TILE_EDGE;
          try {
            const target = tile.getContext("2d", { willReadFrequently: true,
              alpha: !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(this.map.style.oceanColor) });
            if (!target) throw new Error("Cannot allocate cached export terrain");
            target.fillStyle = this.map.style.oceanColor;
            target.fillRect(0, 0, TILE_EDGE, TILE_EDGE);
            this.paint(target, { x, y, width: Math.min(TILE_EDGE, this.map.width - x),
              height: Math.min(TILE_EDGE, this.map.height - y), inset: 0 });
            this.tiles.set(key, tile);
          } catch (error) {
            tile.width = tile.height = 0;
            throw error;
          }
        }
        const left = Math.max(x, bounds.x);
        const top = Math.max(y, bounds.y);
        const width = Math.min(x + TILE_EDGE, right) - left;
        const height = Math.min(y + TILE_EDGE, bottom) - top;
        context.drawImage(tile, left - x, top - y, width, height,
          left - bounds.x + bounds.inset, top - bounds.y + bounds.inset, width, height);
      }
    }
    } finally {
      context.imageSmoothingEnabled = smoothing;
    }
    return true;
  }

  dispose(): void {
    for (const tile of this.tiles.values()) tile.width = tile.height = 0;
    this.tiles.clear();
  }

  private trim(incoming = 0): void {
    while (this.tiles.size > 0 && this.bytes + incoming > this.budget) {
      const key = this.tiles.keys().next().value!;
      const tile = this.tiles.get(key)!;
      this.tiles.delete(key);
      tile.width = tile.height = 0;
    }
  }
}
