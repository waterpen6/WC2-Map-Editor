import type { MapDocument } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { createCanvas } from "./canvas";
import { createRuntimeTerrainPaths } from "./map-paths";
import { renderMapTile } from "./render-tile";
import { createTerrainCanvas } from "./terrain-raster";
import type { RuntimeMapPainter } from "./types";

export async function renderBakedMap(
  map: MapDocument,
  annotationImages: ReadonlyMap<string, CanvasImageSource> = new Map(),
  paperTexture: CanvasImageSource | null = null,
  visualImages: ReadonlyMap<string, CanvasImageSource> = new Map(),
  painter?: RuntimeMapPainter
): Promise<HTMLCanvasElement> {
  const canvas = createCanvas(map.width, map.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error(t("error.exportCanvas"));
  const tile = createCanvas(512, 512);
  const tileContext = tile.getContext("2d");
  if (!tileContext) throw new Error(t("error.exportCanvas"));
  const terrain = createTerrainCanvas(map);
  const paths = createRuntimeTerrainPaths(map);
  try {
    for (let y = 0; y < map.height; y += 500) {
      for (let x = 0; x < map.width; x += 500) {
        const width = Math.min(500, map.width - x);
        const height = Math.min(500, map.height - y);
        tileContext.clearRect(0, 0, 512, 512);
        renderMapTile(tileContext, map, { x, y, width, height, inset: 6 },
          visualImages, terrain, annotationImages, paths, paperTexture, undefined, false, painter);
        context.drawImage(tile, 6, 6, width, height, x, y, width, height);
      }
    }
  } finally {
    tile.width = tile.height = terrain.width = terrain.height = 0;
  }
  return canvas;
}
