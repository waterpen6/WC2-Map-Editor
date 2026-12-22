import { areaDisplayColor, areaVisualTerrain, isDefaultAreaEffects, type AreaEffects, type MapArea, type MapDocument } from "@wc2/domain";
import type { Placement } from "./atlas-packer";
import { createAreaFillPath, type TerrainClipPaths } from "@wc2/render-primitives";
import type { RuntimeMapPainter } from "./types";
import { createRuntimeTerrainPaths } from "./map-paths";
import { createCanvas } from "./canvas";

export function drawAreaSprite(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  area: MapArea,
  placement: Placement,
  texture: CanvasImageSource | null,
  painter?: RuntimeMapPainter,
  sharedTerrainPaths?: TerrainClipPaths,
  sharedContent?: HTMLCanvasElement,
  areaFillPath?: (areaId: number) => Path2D | null
): void {
  
  
  const renderScale = Math.max(1, placement.renderScale ?? 1);
  area = { ...area, bounds: {
    x: area.bounds.x - (placement.refx ?? 0) * renderScale,
    y: area.bounds.y - (placement.refy ?? 0) * renderScale,
    width: placement.width * renderScale,
    height: placement.height * renderScale
  } };
  const paths = buildAreaPaths(map, area, areaFillPath);
  const atlasScale = 1 / Math.max(1, placement.renderScale ?? 1);
  context.save();
  context.beginPath();
  context.rect(placement.x, placement.y, placement.width, placement.height);
  context.clip();
  context.save();
  context.translate(placement.x, placement.y);
  context.scale(atlasScale, atlasScale);
  context.clip(paths.fill, "evenodd");
  if (painter) {
    const terrainPaths = sharedTerrainPaths ?? createRuntimeTerrainPaths(map);
    const terrainPath = areaVisualTerrain(area) === "land" ? terrainPaths.land : terrainPaths.sea;
    const worldOffsets = areaWorldOffsets(map, area);
    if (worldOffsets.length === 1) {
      
      const transform = context.getTransform();
      context.translate(worldOffsets[0]! - area.bounds.x, -area.bounds.y);
      context.clip(terrainPath, "evenodd");
      context.setTransform(transform);
    } else context.clip(localAreaPath(map, area, terrainPath), "evenodd");
    
    
    if (worldOffsets.length === 1 && worldOffsets[0] === 0
      && painter.areaSprite?.(context, { ...area.bounds, inset: 0 })) {
      context.restore();
      context.restore();
      return;
    }
    const content = sharedContent ?? createCanvas(placement.width, placement.height);
    try {
      const contentContext = content.getContext("2d", { willReadFrequently: true });
      if (!contentContext) throw new Error("Cannot allocate area sprite surface");
      contentContext.reset();
      contentContext.scale(atlasScale, atlasScale);
      contentContext.fillStyle = map.style.oceanColor;
      contentContext.fillRect(0, 0, area.bounds.width, area.bounds.height);
      const offsets = areaWorldOffsets(map, area);
      if (offsets.length === 1 && offsets[0] === 0) {
        (painter.areaTerrain ?? painter.terrain)(contentContext, { ...area.bounds, inset: 0 });
      } else {
        
        for (const offset of offsets) {
          const left = Math.max(area.bounds.x, offset);
          const right = Math.min(area.bounds.x + area.bounds.width, offset + map.width);
          contentContext.save();
          contentContext.translate(left - area.bounds.x, 0);
          contentContext.beginPath();
          contentContext.rect(0, 0, right - left, area.bounds.height);
          contentContext.clip();
          (painter.areaTerrain ?? painter.terrain)(contentContext, {
            x: left - offset, y: area.bounds.y, width: right - left, height: area.bounds.height, inset: 0
          });
          contentContext.restore();
        }
      }
      
      
      context.drawImage(content, 0, 0, placement.width, placement.height, 0, 0, area.bounds.width, area.bounds.height);
    } finally { if (!sharedContent) content.width = content.height = 0; }
    context.restore();
    context.restore();
    return;
  }
  context.globalAlpha = area.effects.opacity;
  context.filter = areaFilter(area.effects);
  applyDistortionTransform(context, area);
  context.fillStyle = areaDisplayColor(map, area);
  context.fillRect(0, 0, area.bounds.width, area.bounds.height);
  if (texture && areaVisualTerrain(area) === "land" && map.style.landTextureOpacity > 0) {
    const pattern = context.createPattern(texture, "repeat");
    if (pattern) {
      pattern.setTransform(new DOMMatrix().translate(-area.bounds.x, -area.bounds.y).scale(map.style.landTextureScale));
      if (area.effects.extrude > 0) {
        context.save();
        context.globalAlpha *= area.effects.extrude * map.style.landTextureOpacity * 0.35;
        context.globalCompositeOperation = "multiply";
        for (let offset = 4; offset >= 1; offset -= 1) {
          context.translate(-1, 1);
          context.fillStyle = pattern;
          context.fillRect(0, 0, area.bounds.width, area.bounds.height);
        }
        context.restore();
      }
      const inheritedAlpha = context.globalAlpha;
      context.fillStyle = pattern;
      context.globalCompositeOperation = "multiply";
      context.globalAlpha = inheritedAlpha * map.style.landTextureOpacity * 0.58;
      context.fillRect(0, 0, area.bounds.width, area.bounds.height);
      context.globalCompositeOperation = "overlay";
      context.globalAlpha = inheritedAlpha * map.style.landTextureOpacity * 0.42;
      context.fillRect(0, 0, area.bounds.width, area.bounds.height);
      if (map.style.landTextureTintStrength > 0) {
        context.globalCompositeOperation = "color";
        context.globalAlpha = inheritedAlpha * map.style.landTextureOpacity * map.style.landTextureTintStrength;
        context.fillStyle = map.style.landTextureTint;
        context.fillRect(0, 0, area.bounds.width, area.bounds.height);
      }
      context.globalAlpha = inheritedAlpha;
      context.globalCompositeOperation = "source-over";
    }
  }
  if (!isDefaultAreaEffects(area.effects)) drawEffectOverlay(context, area.effects, area.id, area.bounds.width, area.bounds.height);
  context.restore();
  context.save();
  context.translate(placement.x, placement.y);
  context.scale(atlasScale, atlasScale);
  context.strokeStyle = map.style.borderColor;
  context.lineWidth = map.style.borderWidth;
  context.setLineDash(map.style.borderLineStyle === "dashed"
    ? [map.style.internalDashLength, map.style.internalDashGap]
    : []);
  context.stroke(paths.border);
  context.restore();
  context.restore();
}

function areaFilter(effects: AreaEffects): string {
  const brightness = 2 ** effects.exposure;
  const contrast = effects.contrast + effects.sharpen * 0.28 + effects.highPass * 0.2;
  const saturation = 1 + effects.stylize * 0.45;
  return `brightness(${brightness}) contrast(${contrast}) saturate(${saturation}) blur(${effects.gaussianBlur}px)`;
}

function applyDistortionTransform(context: CanvasRenderingContext2D, area: MapArea): void {
  const effects = area.effects;
  const centerX = area.bounds.width / 2;
  const centerY = area.bounds.height / 2;
  const scaleX = Math.max(0.35, 1 + effects.stretch * 0.35 - effects.squeeze * 0.12);
  const scaleY = Math.max(0.35, 1 - effects.squeeze * 0.35);
  const shear = effects.wave * 0.08 + effects.ripple * 0.04;
  const rotation = (effects.distort * ((area.id % 7) - 3) * Math.PI) / 540;
  context.translate(centerX, centerY);
  context.rotate(rotation);
  context.transform(scaleX, shear, -shear * 0.6, scaleY, 0, 0);
  context.translate(-centerX, -centerY);
}

function drawEffectOverlay(
  context: CanvasRenderingContext2D,
  effects: AreaEffects,
  seed: number,
  width: number,
  height: number
): void {
  const tile = document.createElement("canvas");
  tile.width = 48;
  tile.height = 48;
  const tileContext = tile.getContext("2d");
  if (!tileContext) return;
  const pixels = tileContext.createImageData(tile.width, tile.height);
  for (let y = 0; y < tile.height; y += 1) {
    for (let x = 0; x < tile.width; x += 1) {
      const noise = effectNoise(x, y, seed);
      const offset = (y * tile.width + x) * 4;
      const dust = effects.dustAndScratches > 0 && noise > 0.985 - effects.dustAndScratches * 0.08;
      const pointSpacing = 3 + Math.round(effects.pointillize * 7);
      const dot = effects.pointillize > 0 && Math.hypot((x % pointSpacing) - pointSpacing / 2, (y % pointSpacing) - pointSpacing / 2) < pointSpacing * 0.28;
      const luminance = dust ? 235 : dot ? 24 : noise > 0.5 ? 255 : 0;
      pixels.data[offset] = luminance;
      pixels.data[offset + 1] = luminance;
      pixels.data[offset + 2] = luminance;
      pixels.data[offset + 3] = Math.round(Math.max(
        effects.noise * 44,
        dust ? effects.dustAndScratches * 170 : 0,
        dot ? effects.pointillize * 105 : 0
      ));
    }
  }
  tileContext.putImageData(pixels, 0, 0);
  const pattern = context.createPattern(tile, "repeat");
  if (pattern) {
    context.save();
    context.filter = "none";
    context.globalCompositeOperation = effects.highPass > 0.4 ? "overlay" : "soft-light";
    context.fillStyle = pattern;
    context.fillRect(0, 0, width, height);
    context.restore();
  }
  if (effects.emboss > 0) {
    context.save();
    context.filter = "none";
    context.globalAlpha *= effects.emboss * 0.28;
    context.globalCompositeOperation = "overlay";
    context.fillStyle = "#ffffff";
    context.translate(-2, -2);
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#111111";
    context.translate(4, 4);
    context.fillRect(0, 0, width, height);
    context.restore();
  }
}

function effectNoise(x: number, y: number, seed: number): number {
  let value = Math.imul(x + seed * 17 + 11, 374761393) ^ Math.imul(y + seed * 29 + 7, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function buildAreaPaths(map: MapDocument, area: MapArea, areaFillPath?: (areaId: number) => Path2D | null): { fill: Path2D; border: Path2D } {
  const world = areaFillPath ? areaFillPath(area.id) : createAreaFillPath(map, area.id);
  const fill = world ? localAreaPath(map, area, world) : new Path2D();
  return { fill, border: fill };
}

function areaWorldOffsets(map: MapDocument, area: MapArea): number[] {
  if (!map.wrapX) return [0];
  const first = Math.floor(area.bounds.x / map.width);
  const last = Math.ceil((area.bounds.x + area.bounds.width) / map.width) - 1;
  return Array.from({ length: last - first + 1 }, (_, index) => (first + index) * map.width);
}

export function localAreaPath(map: MapDocument, area: MapArea, world: Path2D): Path2D {
  const local = new Path2D();
  for (const offset of areaWorldOffsets(map, area)) {
    local.addPath(world, new DOMMatrix().translate(offset - area.bounds.x, -area.bounds.y));
  }
  return local;
}
