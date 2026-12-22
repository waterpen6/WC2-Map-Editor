import type { MapArea, MapDocument } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { createAreaFillPathFactory } from "@wc2/render-primitives";
import { drawAreaSprite } from "./area-sprite";
import { packRectangles, type PackedPage, type PackItem, type Placement } from "./atlas-packer";
import { canvasToBlob, createCanvas } from "./canvas";
import type { RuntimeAssetFile } from "./types";
import type { RuntimeAssetOptions } from "./types";
import { publishRuntimeFile } from "./types";
import { createSerialQueue, forEachConcurrent, throwIfAborted, yieldToBrowser } from "./task-control";
import { createRuntimeTerrainPaths } from "./map-paths";

const ZONE_SIZE = 1000;
const ATLAS_SIZE = 1024;
const ATLAS_PADDING = 1;
const MAXIMUM_SPRITE_EDGE = ATLAS_SIZE - ATLAS_PADDING * 2;

export interface ZoneAtlasLayout {
  zone: number;
  page: PackedPage;
  pageIndex: number;
}

export async function createZoneAtlases(
  map: MapDocument,
  texture: CanvasImageSource | null,
  options: RuntimeAssetOptions = {},
  tasks: ZoneAtlasLayout[] = createZoneAtlasLayout(map),
  areaFillPath = options.mapPainter?.areaFillPath ?? createAreaFillPathFactory(map)
): Promise<RuntimeAssetFile[]> {
  const files: RuntimeAssetFile[] = new Array(tasks.length * 2);
  let completed = 0;
  let renderMs = 0;
  const prepare = createSerialQueue();
  const spriteCanvases = new Map<number, HTMLCanvasElement>();
  const spriteCanvas = (placement: Placement): HTMLCanvasElement => {
    const width = Math.max(16, 2 ** Math.ceil(Math.log2(placement.width)));
    const height = Math.max(16, 2 ** Math.ceil(Math.log2(placement.height)));
    const key = width * 2048 + height;
    let surface = spriteCanvases.get(key);
    if (!surface) {
      surface = createCanvas(width, height);
      spriteCanvases.set(key, surface);
    }
    return surface;
  };
  const terrainPaths = options.mapPainter
    ? options.mapPainter.terrainPaths ?? createRuntimeTerrainPaths(map) : undefined;
  const canvas = createCanvas(ATLAS_SIZE, ATLAS_SIZE);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error(t("error.atlasCanvas"));
  try {
    await forEachConcurrent(tasks.length, options.webpEncoder
      ? (active) => options.webpEncoder!.prepareConcurrency(ATLAS_SIZE * ATLAS_SIZE * 12, active)
      : 1, async (taskIndex) => {
      throwIfAborted(options.signal);
      const { zone, page, pageIndex } = tasks[taskIndex]!;
      const { encoding } = await prepare(async () => {
        throwIfAborted(options.signal);
        await options.webpEncoder?.checkpoint(() => {
          canvas.width = ATLAS_SIZE;
          for (const surface of spriteCanvases.values()) surface.width = surface.height = 0;
          spriteCanvases.clear();
        });
        context.reset();
        let sliceStarted = performance.now();
        for (const placement of page.placements) {
          throwIfAborted(options.signal);
          const area = map.areas[placement.id];
          if (area && options.mapPainter?.prepare) {
            const scale = Math.max(1, placement.renderScale ?? 1);
            await options.mapPainter.prepare({ x: area.bounds.x - (placement.refx ?? 0) * scale,
              y: area.bounds.y - (placement.refy ?? 0) * scale, width: placement.width * scale,
              height: placement.height * scale, inset: 0 }, 1 / scale);
          }
          if (area) drawAreaSprite(context, map, area, placement, texture, options.mapPainter, terrainPaths,
            options.mapPainter ? spriteCanvas(placement) : undefined, areaFillPath);
          if (performance.now() - sliceStarted >= 8) {
            renderMs += performance.now() - sliceStarted;
            await yieldToBrowser();
            throwIfAborted(options.signal);
            sliceStarted = performance.now();
          }
        }
        renderMs += performance.now() - sliceStarted;
        return { encoding: canvasToBlob(canvas, "image/webp", options.webpEncoder) };
      });
      const baseName = `m${map.mapId}_zone${zone}_${pageIndex + 1}`;
      files[taskIndex * 2] = { name: `${baseName}.webp`, data: await encoding };
      files[taskIndex * 2 + 1] = { name: `${baseName}.xml`, data: serializeAtlas(`${baseName}.webp`, page.placements) };
      throwIfAborted(options.signal);
      await publishRuntimeFile(files[taskIndex * 2]!, options);
      await publishRuntimeFile(files[taskIndex * 2 + 1]!, options);
      completed += 1;
      options.onProgress?.({
        phase: "zones",
        renderMs,
        ...(options.webpEncoder ? { scheduler: options.webpEncoder.diagnostics } : {}),
        concurrency: options.webpEncoder?.concurrency ?? 1,
        recoveryCount: options.webpEncoder?.recoveryCount ?? 0,
        ...(options.webpEncoder?.lastRecoveryError ? { recoveryError: options.webpEncoder.lastRecoveryError } : {}),
        completed,
        total: tasks.length,
        message: t("operation.zoneAtlas", { current: completed, total: tasks.length })
      });
      await yieldToBrowser();
    }, options.webpEncoder?.recover);
  } finally {
    for (const surface of spriteCanvases.values()) surface.width = surface.height = 0;
    spriteCanvases.clear();
    canvas.width = 0;
    canvas.height = 0;
  }
  return files;
}

export function createZoneAtlasLayout(
  map: MapDocument, retained?: ReadonlyMap<number, PackItem>, fill = createAreaFillPathFactory(map)
): ZoneAtlasLayout[] {
  const maximumZoneCount = Math.ceil(map.width / ZONE_SIZE) * Math.ceil(map.height / ZONE_SIZE);
  const items: PackItem[] = spatiallyOrderedAreas(map).map(area => retained?.get(area.id)
    ?? areaPackItem(area, fill.bounds(area.id) ?? area.bounds));
  for (const item of items) packRectangles([item]);
  let pages: PackedPage[];
  try {
    
    
    const groups = new Map<number, PackItem[]>();
    const columns = Math.ceil(map.width / 4096);
    for (const item of items) {
      const bounds = map.areas[item.id]!.bounds;
      const key = Math.floor((bounds.y + bounds.height / 2) / 4096) * columns
        + Math.min(columns - 1, Math.floor((bounds.x + bounds.width / 2) / 4096));
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }
    pages = [...groups.values()].flatMap(group => packRectangles(group, ATLAS_SIZE, items.length));
    if (pages.length > maximumZoneCount * 2) {
      pages = packRectangles(items, ATLAS_SIZE, maximumZoneCount * 2);
    }
  } catch {
    throw new Error(t("error.atlasZoneCount", {
      limit: maximumZoneCount
    }));
  }
  return pages.map((page, pageNumber) => ({
    zone: Math.floor(pageNumber / 2) + 1,
    page,
    pageIndex: pageNumber % 2
  }));
}

export function areaPackItem(area: MapArea, bounds = area.bounds): PackItem {
  const expanded = bounds.x !== area.bounds.x || bounds.y !== area.bounds.y
    || bounds.width !== area.bounds.width || bounds.height !== area.bounds.height;
  
  const maximumEdge = expanded ? MAXIMUM_SPRITE_EDGE - 2 : MAXIMUM_SPRITE_EDGE;
  const renderScale = Math.max(
    1,
    bounds.width / maximumEdge,
    bounds.height / maximumEdge
  );
  const refx = Math.ceil((area.bounds.x - bounds.x) / renderScale);
  const refy = Math.ceil((area.bounds.y - bounds.y) / renderScale);
  return {
    id: area.id,
    width: Math.min(MAXIMUM_SPRITE_EDGE, Math.max(1, Math.ceil((bounds.x + bounds.width - area.bounds.x) / renderScale) + refx)),
    height: Math.min(MAXIMUM_SPRITE_EDGE, Math.max(1, Math.ceil((bounds.y + bounds.height - area.bounds.y) / renderScale) + refy)),
    ...(refx ? { refx } : {}),
    ...(refy ? { refy } : {}),
    ...(renderScale > 1 ? { renderScale } : {})
  };
}

function spatiallyOrderedAreas(map: MapDocument): MapArea[] {
  const columns = Math.ceil(map.width / ZONE_SIZE);
  const rows = Math.ceil(map.height / ZONE_SIZE);
  return Object.values(map.areas).map((area) => {
    const centerX = area.bounds.x + area.bounds.width / 2;
    const centerY = area.bounds.y + area.bounds.height / 2;
    const row = Math.max(0, Math.min(rows - 1, Math.floor(centerY / ZONE_SIZE)));
    const column = Math.max(0, Math.min(columns - 1, Math.floor(centerX / ZONE_SIZE)));
    const traversedColumn = row % 2 === 0 ? column : columns - 1 - column;
    return { area, order: row * columns + traversedColumn, centerX, centerY };
  }).sort((left, right) => (
    left.order - right.order ||
    left.centerY - right.centerY ||
    left.centerX - right.centerX ||
    left.area.id - right.area.id
  )).map(({ area }) => area);
}

export function serializeAtlas(textureName: string, placements: Placement[]): string {
  const images = placements
    .sort((left, right) => left.id - right.id)
    .map((item) => {
      const scale = item.renderScale && item.renderScale !== 1
        ? ` scale="${item.renderScale.toFixed(8)}"`
        : "";
      return `    <Image name="${item.id.toString().padStart(4, "0")}.png" x="${item.x}" y="${item.y}" w="${item.width}" h="${item.height}" refx="${item.refx ?? 0}" refy="${item.refy ?? 0}"${scale} />`;
    })
    .join("\n");
  return `<Texture name="${textureName}" />\n<Images>\n${images}\n</Images>\n`;
}
