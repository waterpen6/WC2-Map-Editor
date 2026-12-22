const TEXTURE_SIZE = 1024;
let textureTile: HTMLCanvasElement | null = null;

export interface MapTextureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  offsetX?: number;
  offsetY?: number;
}

export interface PaperTextureOptions {
  opacity: number;
  scale: number;
}

export interface PaperTexturePatternOptions {
  scale: number;
}

function noise(x: number, y: number, seed: number): number {
  let value = Math.imul(x + seed * 1013, 374761393) ^ Math.imul(y + seed * 1619, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 0xffffffff;
}

function periodicNoise(x: number, y: number, cellSize: number, seed: number): number {
  const latticeSize = TEXTURE_SIZE / cellSize;
  const sourceX = x / cellSize;
  const sourceY = y / cellSize;
  const x0 = Math.floor(sourceX) % latticeSize;
  const y0 = Math.floor(sourceY) % latticeSize;
  const x1 = (x0 + 1) % latticeSize;
  const y1 = (y0 + 1) % latticeSize;
  const tx = fade(sourceX - Math.floor(sourceX));
  const ty = fade(sourceY - Math.floor(sourceY));
  const top = mix(noise(x0, y0, seed), noise(x1, y0, seed), tx);
  const bottom = mix(noise(x0, y1, seed), noise(x1, y1, seed), tx);
  return mix(top, bottom, ty);
}

function fade(value: number): number {
  return value * value * (3 - 2 * value);
}

function mix(left: number, right: number, ratio: number): number {
  return left + (right - left) * ratio;
}

export function getOriginalMapTextureTile(): HTMLCanvasElement {
  if (textureTile) return textureTile;
  const canvas = document.createElement("canvas");
  canvas.width = TEXTURE_SIZE;
  canvas.height = TEXTURE_SIZE;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const pixels = context.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  for (let y = 0; y < TEXTURE_SIZE; y += 1) {
    for (let x = 0; x < TEXTURE_SIZE; x += 1) {
      const fine = periodicNoise(x, y, 2, 7) - 0.5;
      const broad = periodicNoise(x, y, 128, 19) - 0.5;
      const coarse = periodicNoise(x, y, 32, 31) - 0.5;
      const grain = periodicNoise(x, y, 8, 47) - 0.5;
      const horizontalFiber = Math.sin(Math.PI * 2 * (y * 91 / TEXTURE_SIZE + Math.sin(Math.PI * 2 * x * 3 / TEXTURE_SIZE) * 0.2));
      const verticalFiber = Math.sin(Math.PI * 2 * (x * 137 / TEXTURE_SIZE + Math.sin(Math.PI * 2 * y * 5 / TEXTURE_SIZE) * 0.12));
      const value = Math.max(66, Math.min(194, Math.round(
        128 + broad * 58 + coarse * 34 + grain * 19 + fine * 7 + horizontalFiber * 4 + verticalFiber * 2
      )));
      const offset = (y * TEXTURE_SIZE + x) * 4;
      pixels.data[offset] = value;
      pixels.data[offset + 1] = value;
      pixels.data[offset + 2] = value;
      pixels.data[offset + 3] = 178;
    }
  }
  context.putImageData(pixels, 0, 0);
  textureTile = canvas;
  return canvas;
}

export function drawPaperTexture(
  context: CanvasRenderingContext2D,
  texture: CanvasImageSource,
  region: MapTextureRegion,
  options: PaperTextureOptions
): void {
  const pattern = context.createPattern(texture, "repeat");
  if (!pattern || options.opacity <= 0) return;
  const scale = Math.max(0.1, options.scale);
  pattern.setTransform(new DOMMatrix().scale(scale));
  context.save();
  const inheritedAlpha = context.globalAlpha;
  context.fillStyle = pattern;
  context.globalCompositeOperation = "multiply";
  context.globalAlpha = inheritedAlpha * Math.min(1, options.opacity);
  context.fillRect(region.x, region.y, region.width, region.height);
  context.restore();
}

export function drawPaperTexturePattern(
  context: CanvasRenderingContext2D,
  texture: CanvasImageSource,
  region: MapTextureRegion,
  options: PaperTexturePatternOptions
): void {
  const pattern = context.createPattern(texture, "repeat");
  if (!pattern) return;
  pattern.setTransform(new DOMMatrix().scale(Math.max(0.1, options.scale)));
  context.save();
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = 1;
  context.fillStyle = pattern;
  context.fillRect(region.x, region.y, region.width, region.height);
  context.restore();
}

export function drawOriginalMapPatina(
  context: CanvasRenderingContext2D,
  mapWidth: number,
  mapHeight: number,
  region: MapTextureRegion
): void {
  const pattern = context.createPattern(getOriginalMapTextureTile(), "repeat");
  if (!pattern) return;
  const offsetX = region.offsetX ?? 0;
  const offsetY = region.offsetY ?? 0;
  context.save();
  const inheritedAlpha = context.globalAlpha;
  context.translate(offsetX, offsetY);
  context.globalCompositeOperation = "soft-light";
  context.globalAlpha = inheritedAlpha * 0.29;
  context.fillStyle = pattern;
  context.fillRect(region.x, region.y, region.width, region.height);

  drawTacticalGrid(context, region);

  context.globalCompositeOperation = "multiply";
  context.globalAlpha = inheritedAlpha;
  const radius = Math.hypot(mapWidth, mapHeight) * 0.58;
  const vignette = context.createRadialGradient(mapWidth * 0.5, mapHeight * 0.48, radius * 0.18, mapWidth * 0.5, mapHeight * 0.48, radius);
  vignette.addColorStop(0, "rgba(31, 30, 39, 0)");
  vignette.addColorStop(0.72, "rgba(31, 30, 39, 0.025)");
  vignette.addColorStop(1, "rgba(24, 27, 43, 0.2)");
  context.fillStyle = vignette;
  context.fillRect(region.x, region.y, region.width, region.height);
  context.restore();
}

function drawTacticalGrid(context: CanvasRenderingContext2D, region: MapTextureRegion): void {
  const minorStep = 128;
  const majorStep = minorStep * 4;
  const endX = region.x + region.width;
  const endY = region.y + region.height;
  context.globalCompositeOperation = "screen";
  context.setLineDash([12, 9]);
  for (let step = minorStep; step <= majorStep; step *= 4) {
    context.beginPath();
    for (let x = Math.floor(region.x / step) * step; x <= endX; x += step) {
      context.moveTo(x, region.y);
      context.lineTo(x, endY);
    }
    for (let y = Math.floor(region.y / step) * step; y <= endY; y += step) {
      context.moveTo(region.x, y);
      context.lineTo(endX, y);
    }
    context.strokeStyle = step === majorStep ? "rgba(144, 153, 174, 0.17)" : "rgba(128, 139, 164, 0.085)";
    context.lineWidth = step === majorStep ? 1.2 : 0.7;
    context.stroke();
  }
  context.setLineDash([]);
}
