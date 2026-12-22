import type { MapDocument, Rect } from "@wc2/domain";
import {
  drawOriginalMapPatina,
  drawPaperTexturePattern,
  createSourceTexturePattern,
  getOriginalMapTextureTile,
  type TerrainClipPaths
} from "@wc2/render-primitives";
import { createFeatureTextureCanvas } from "./texture-feature-synthesis";

const MAX_TEXTURE_RASTER_EDGE = 4096;
const MAX_TEXTURE_RASTER_PIXELS = 768 * 1024;
export const TERRAIN_TEXTURE_SCALES = [0.0625, 0.125, 0.25] as const;
export type TerrainTextureScale = typeof TERRAIN_TEXTURE_SCALES[number];

export function terrainTextureRasterScale(map: Pick<MapDocument, "width" | "height">, requested: number): number {
  return Math.min(requested, MAX_TEXTURE_RASTER_EDGE / map.width, MAX_TEXTURE_RASTER_EDGE / map.height,
    Math.sqrt(MAX_TEXTURE_RASTER_PIXELS / Math.max(1, map.width * map.height)));
}

export interface TerrainTextureLayer {
  land: HTMLCanvasElement;
  ocean: HTMLCanvasElement;
  paper: HTMLCanvasElement;
  landPattern?: CanvasPattern;
  oceanPattern?: CanvasPattern;
  sourceClips?: TerrainClipPaths;
  worldWidth?: number;
  worldHeight?: number;
}

export function createClippedTerrainCanvas(
  source: CanvasImageSource,
  map: MapDocument,
  clips: TerrainClipPaths,
  width: number,
  height: number
): HTMLCanvasElement {
  return createTerrainClipCanvas(source, map, clips, width, height, true);
}

export function createLandTerrainCanvas(
  source: CanvasImageSource,
  map: MapDocument,
  clips: TerrainClipPaths,
  width: number,
  height: number
): HTMLCanvasElement {
  return createTerrainClipCanvas(source, map, clips, width, height, false);
}

function createTerrainClipCanvas(
  source: CanvasImageSource,
  map: MapDocument,
  clips: TerrainClipPaths,
  width: number,
  height: number,
  includeOcean: boolean
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  context.setTransform(canvas.width / map.width, 0, 0, canvas.height / map.height, 0, 0);
  if (includeOcean) {
    context.fillStyle = map.style.oceanColor;
    context.fillRect(0, 0, map.width, map.height);
  }
  context.save();
  context.clip(clips.land, "evenodd");
  context.imageSmoothingEnabled = false;
  context.drawImage(source, 0, 0, map.width, map.height);
  context.restore();
  return canvas;
}

export function createTerrainTextureLayer(
  map: MapDocument,
  clips: TerrainClipPaths,
  paperTexture: CanvasImageSource | null,
  requestedScale: number,
  oceanTexture: CanvasImageSource | null = null
): TerrainTextureLayer {
  return clipTerrainTextureSources(
    map,
    clips,
    createTerrainTextureSources(map, paperTexture, requestedScale, oceanTexture)
  );
}

export function createTerrainTextureSources(
  map: MapDocument,
  paperTexture: CanvasImageSource | null,
  requestedScale: number,
  oceanTexture: CanvasImageSource | null = null
): TerrainTextureLayer {
  const scale = terrainTextureRasterScale(map, requestedScale);
  const width = Math.max(1, Math.ceil(map.width * scale));
  const height = Math.max(1, Math.ceil(map.height * scale));
  const ocean = document.createElement("canvas");
  const land = document.createElement("canvas");
  const paper = document.createElement("canvas");
  ocean.width = land.width = paper.width = width;
  ocean.height = land.height = paper.height = height;
  const region = { x: 0, y: 0, width: map.width, height: map.height };
  let landPattern: CanvasPattern | undefined;
  let oceanPattern: CanvasPattern | undefined;
  const oceanContext = ocean.getContext("2d");
  if (oceanContext) {
    oceanContext.setTransform(scale, 0, 0, scale, 0, 0);
    if (oceanTexture && (map.oceanTexture?.textureSampling === "source" || map.oceanTexture?.textureSampling === "stretch")) {
      oceanPattern = createSourceTexturePattern(oceanContext, oceanTexture, {
        scale: map.style.oceanTextureScale, worldWidth: map.width, wrapX: map.wrapX,
        worldHeight: map.height, stretch: map.oceanTexture.textureSampling === 'stretch',
        ...(map.oceanTexture.bounds ? { bounds: map.oceanTexture.bounds } : {}),
        tint: map.style.oceanTextureTint, tintStrength: map.style.oceanTextureTintStrength
      });
    } else if (oceanTexture) {
      const placement = map.oceanTexture?.bounds ?? region;
      const sourceScale = terrainTextureRasterScale(placement, requestedScale);
      const synthesized = createFeatureTextureCanvas(oceanTexture, Math.max(1, Math.ceil(placement.width * sourceScale)), Math.max(1, Math.ceil(placement.height * sourceScale)), {
        wrapX: map.wrapX,
        scale: map.style.oceanTextureScale
      });
      if (synthesized) oceanContext.drawImage(synthesized, placement.x, placement.y, placement.width, placement.height);
      else drawOriginalMapPatina(oceanContext, map.width, map.height, region);
    } else {
      drawOriginalMapPatina(oceanContext, map.width, map.height, region);
    }
    if (!oceanPattern) applyTextureTint(
      oceanContext,
      region,
      map.style.oceanTextureTint,
      map.style.oceanTextureTintStrength,
      !oceanTexture
    );
  }
  let customLandTextureDrawn = false;
  const landContext = land.getContext("2d");
  if (landContext && paperTexture) {
    landContext.setTransform(scale, 0, 0, scale, 0, 0);
    if (map.areaTexture?.textureSampling === "source" || map.areaTexture?.textureSampling === "stretch") {
      landPattern = createSourceTexturePattern(landContext, paperTexture, {
        scale: map.style.landTextureScale, worldWidth: map.width, wrapX: map.wrapX,
        worldHeight: map.height, stretch: map.areaTexture.textureSampling === 'stretch',
        ...(map.areaTexture.bounds ? { bounds: map.areaTexture.bounds } : {}),
        tint: map.style.landTextureTint, tintStrength: map.style.landTextureTintStrength
      });
      customLandTextureDrawn = true;
    } else {
      const placement = map.areaTexture?.bounds ?? region;
      const sourceScale = terrainTextureRasterScale(placement, requestedScale);
      const synthesized = createFeatureTextureCanvas(paperTexture, Math.max(1, Math.ceil(placement.width * sourceScale)), Math.max(1, Math.ceil(placement.height * sourceScale)), {
      wrapX: map.wrapX,
      scale: map.style.landTextureScale
    });
    if (synthesized) {
      landContext.drawImage(synthesized, placement.x, placement.y, placement.width, placement.height);
      applyTextureTint(
        landContext,
        region,
        map.style.landTextureTint,
        map.style.landTextureTintStrength
      );
      customLandTextureDrawn = true;
    }
    }
  }
  const paperContext = paper.getContext("2d");
  if (paperContext && !customLandTextureDrawn) {
    paperContext.setTransform(scale, 0, 0, scale, 0, 0);
    drawPaperTexturePattern(paperContext, getOriginalMapTextureTile(), region, {
      scale: map.style.landTextureScale
    });
    applyTextureTint(
      paperContext,
      region,
      map.style.landTextureTint,
      map.style.landTextureTintStrength
    );
  }
  return { land, ocean, paper, ...(landPattern ? { landPattern } : {}), ...(oceanPattern ? { oceanPattern } : {}),
    worldWidth: map.width, worldHeight: map.height };
}

export function clipTerrainTextureSources(
  map: MapDocument,
  clips: TerrainClipPaths,
  sources: TerrainTextureLayer
): TerrainTextureLayer {
  return {
    ...sources,
    sourceClips: clips,
    land: clipTextureSource(map, sources.land, clips.land),
    ocean: clipTextureSource(map, sources.ocean, clips.sea),
    paper: clipTextureSource(map, sources.paper, clips.land)
  };
}

function clipTextureSource(
  map: MapDocument,
  source: HTMLCanvasElement,
  clip: Path2D
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  context.setTransform(canvas.width / map.width, 0, 0, canvas.height / map.height, 0, 0);
  context.clip(clip, "evenodd");
  context.drawImage(source, 0, 0, map.width, map.height);
  return canvas;
}

export function createTerrainBaseLayer(
  terrain: CanvasImageSource,
  texture: TerrainTextureLayer,
  landTextureOpacity = 1,
  oceanTextureOpacity = 1
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = texture.ocean.width;
  canvas.height = texture.ocean.height;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(terrain, 0, 0, canvas.width, canvas.height);
  drawTextureLayer(context, texture.land, canvas.width, canvas.height, landTextureOpacity);
  drawTextureLayer(context, texture.ocean, canvas.width, canvas.height, oceanTextureOpacity);
  if (texture.landPattern || texture.oceanPattern) {
    context.save();
    context.scale(canvas.width / texture.worldWidth!, canvas.height / texture.worldHeight!);
    const region = { x: 0, y: 0, width: texture.worldWidth!, height: texture.worldHeight! };
    drawSourcePattern(context, texture.landPattern, region, landTextureOpacity, texture.sourceClips?.land);
    drawSourcePattern(context, texture.oceanPattern, region, oceanTextureOpacity, texture.sourceClips?.sea);
    context.restore();
  }
  return canvas;
}

export function drawTerrainComposite(
  context: CanvasRenderingContext2D,
  terrain: CanvasImageSource,
  paperTexture: CanvasImageSource | null,
  map: MapDocument,
  visible?: Rect,
  clips?: TerrainClipPaths,
  smoothingQuality: ImageSmoothingQuality = "high",
  smoothingEnabled = true
): void {
  context.save();
  if (clips) context.clip(clips.land, "evenodd");
  context.imageSmoothingEnabled = smoothingEnabled;
  context.imageSmoothingQuality = smoothingQuality;
  drawVisibleMapImage(context, terrain, map, visible);
  const opacity = paperTexture ? normalizedOpacity(map.style.landTextureOpacity) : 0;
  if (paperTexture && opacity > 0) {
    context.globalCompositeOperation = "multiply";
    context.globalAlpha = opacity;
    drawVisibleMapImage(context, paperTexture, map, visible);
  }
  context.restore();
}

export function drawLiveTerrainComposite(
  context: CanvasRenderingContext2D,
  terrain: CanvasImageSource | null,
  texture: TerrainTextureLayer,
  map: MapDocument,
  visible?: Rect,
  clips?: TerrainClipPaths,
  smoothingQuality: ImageSmoothingQuality = "high",
  smoothingEnabled = true
): void {
  clips ??= texture.sourceClips;
  const landBlend = map.areaTexture && map.style.landTextureFollowsColor ? 'soft-light' : undefined;
  if (clips) {
    context.save();
    context.clip(clips.sea, "evenodd");
    context.imageSmoothingEnabled = smoothingEnabled;
    context.imageSmoothingQuality = smoothingQuality;
    drawOceanTexture(context, texture, map, visible);
    context.restore();

    context.save();
    context.clip(clips.land, "evenodd");
    context.imageSmoothingEnabled = smoothingEnabled;
    context.imageSmoothingQuality = smoothingQuality;
    if (terrain) drawVisibleMapImage(context, terrain, map, visible);
    if (texture.landPattern) {
      drawSourcePattern(context, texture.landPattern, visible ?? { x: 0, y: 0, width: map.width, height: map.height }, map.style.landTextureOpacity, undefined, landBlend);
    } else {
      drawVisibleTextureLayer(context, texture.land, map, visible, map.style.landTextureOpacity, landBlend);
    }
    const landOpacity = normalizedOpacity(map.style.landTextureOpacity);
    if (landOpacity > 0 && !texture.landPattern) {
      context.globalCompositeOperation = "multiply";
      context.globalAlpha = landOpacity;
      drawVisibleMapImage(context, texture.paper, map, visible);
    }
    context.restore();
    return;
  }
  context.save();
  context.imageSmoothingEnabled = smoothingEnabled;
  context.imageSmoothingQuality = smoothingQuality;
  if (terrain) drawVisibleMapImage(context, terrain, map, visible);
  drawVisibleTextureLayer(context, texture.land, map, visible, map.style.landTextureOpacity, landBlend);
  drawSourcePattern(context, texture.landPattern, visible ?? { x: 0, y: 0, width: map.width, height: map.height }, map.style.landTextureOpacity, undefined, landBlend);
  drawOceanTexture(context, texture, map, visible);
  const landOpacity = normalizedOpacity(map.style.landTextureOpacity);
  if (landOpacity > 0) {
    context.globalCompositeOperation = "multiply";
    context.globalAlpha = landOpacity;
    drawVisibleMapImage(context, texture.paper, map, visible);
  }
  context.restore();
}

function drawVisibleMapImage(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  map: MapDocument,
  visible?: Rect
): void {
  if (!visible) {
    context.drawImage(source, 0, 0, map.width, map.height);
    return;
  }
  const x = Math.max(0, visible.x);
  const y = Math.max(0, visible.y);
  const right = Math.min(map.width, visible.x + visible.width);
  const bottom = Math.min(map.height, visible.y + visible.height);
  if (right <= x || bottom <= y) return;
  const dimensions = source as unknown as {
    width?: number;
    height?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
  };
  const sourceWidth = numericDimension(dimensions.naturalWidth, dimensions.videoWidth, dimensions.width);
  const sourceHeight = numericDimension(dimensions.naturalHeight, dimensions.videoHeight, dimensions.height);
  if (sourceWidth <= 0 || sourceHeight <= 0) return;
  const width = right - x;
  const height = bottom - y;
  context.drawImage(
    source,
    x / map.width * sourceWidth,
    y / map.height * sourceHeight,
    width / map.width * sourceWidth,
    height / map.height * sourceHeight,
    x,
    y,
    width,
    height
  );
}

export function drawLandTextures(
  context: CanvasRenderingContext2D, texture: TerrainTextureLayer, map: MapDocument, visible?: Rect
): void {
  const blend = map.areaTexture && map.style.landTextureFollowsColor ? 'soft-light' : undefined;
  if (texture.landPattern) {
    drawSourcePattern(context, texture.landPattern, visible ?? { x: 0, y: 0, width: map.width, height: map.height },
      map.style.landTextureOpacity, texture.sourceClips?.land, blend);
    return;
  }
  drawVisibleTextureLayer(context, texture.land, map, visible, map.style.landTextureOpacity, blend);
  const opacity = normalizedOpacity(map.style.landTextureOpacity);
  if (opacity <= 0) return;
  context.save();
  context.globalCompositeOperation = "multiply";
  context.globalAlpha = opacity;
  drawVisibleMapImage(context, texture.paper, map, visible);
  context.restore();
}

export function drawOceanTexture(
  context: CanvasRenderingContext2D, texture: TerrainTextureLayer, map: MapDocument, visible?: Rect
): void {
  const blend = map.oceanTexture && map.style.oceanTextureFollowsColor ? 'soft-light' : undefined;
  if (texture.oceanPattern) {
    drawSourcePattern(context, texture.oceanPattern, visible ?? { x: 0, y: 0, width: map.width, height: map.height },
      map.style.oceanTextureOpacity, texture.sourceClips?.sea, blend);
    return;
  }
  drawVisibleTextureLayer(context, texture.ocean, map, visible, map.style.oceanTextureOpacity, blend);
}

function drawSourcePattern(
  context: CanvasRenderingContext2D, pattern: CanvasPattern | undefined,
  region: Rect, opacity: number, clip?: Path2D, blend?: GlobalCompositeOperation
): void {
  if (!pattern || opacity <= 0) return;
  context.save();
  if (clip) context.clip(clip, "evenodd");
  if (blend) context.globalCompositeOperation = blend;
  context.globalAlpha *= normalizedOpacity(opacity);
  context.fillStyle = pattern;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.fillRect(region.x, region.y, region.width, region.height);
  context.restore();
}

function drawTextureLayer(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  width: number,
  height: number,
  opacity: number
): void {
  const alpha = normalizedOpacity(opacity);
  if (alpha <= 0) return;
  context.save();
  context.globalAlpha = alpha;
  context.drawImage(source, 0, 0, width, height);
  context.restore();
}

function drawVisibleTextureLayer(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  map: MapDocument,
  visible: Rect | undefined,
  opacity: number,
  blend?: GlobalCompositeOperation
): void {
  const alpha = normalizedOpacity(opacity);
  if (alpha <= 0) return;
  context.save();
  if (blend) context.globalCompositeOperation = blend;
  context.globalAlpha = alpha;
  drawVisibleMapImage(context, source, map, visible);
  context.restore();
}

function applyTextureTint(
  context: CanvasRenderingContext2D,
  region: Rect,
  color: string,
  strength: number,
  preserveAlpha = false
): void {
  const alpha = normalizedOpacity(strength);
  if (alpha <= 0 || !/^#[0-9a-f]{6}$/i.test(color)) return;
  context.save();
  context.globalCompositeOperation = preserveAlpha ? "source-atop" : "color";
  context.globalAlpha = alpha;
  context.fillStyle = color;
  context.fillRect(region.x, region.y, region.width, region.height);
  context.restore();
}

function normalizedOpacity(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function numericDimension(...values: Array<number | undefined>): number {
  return values.find((value): value is number => typeof value === "number" && Number.isFinite(value)) ?? 0;
}
