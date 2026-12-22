import {
  isDefaultAreaEffects,
  type AreaEffectOverride,
  type AreaEffects,
  type MapArea
} from "@wc2/domain";

export interface AreaEffectRaster {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  coordinates?: { x: number; y: number; step: number; gridSize: number };
  preserveBoundaryGeometry?: boolean;
}

export function applyAreaEffectsToRaster(
  raster: AreaEffectRaster,
  areaIds: Int16Array,
  areas: Readonly<Record<number, MapArea>>,
  override: AreaEffectOverride | null = null
): void {
  if (raster.width * raster.height !== areaIds.length) return;
  const active = new Map<number, AreaEffects>();
  for (const area of Object.values(areas)) {
    const effects = override?.targetAreaIds.has(area.id)
      ? { ...area.effects, [override.key]: override.value }
      : area.effects;
    if (!isDefaultAreaEffects(effects)) active.set(area.id, effects);
  }
  if (active.size === 0) return;
  const source = raster.data.slice();
  const coordinates = raster.coordinates;
  const boundaryGuard = raster.preserveBoundaryGeometry && [...active.values()].some(effects =>
    effects.stretch || effects.squeeze || effects.wave || effects.ripple || effects.distort)
    ? boundaryDistances(areaIds, raster.width, raster.height, Math.ceil(4 / (coordinates?.step ?? 1))) : null;
  const bounds = coordinates
    ? new Map(Object.values(areas).map(area => [area.id, {
      minX: area.bounds.x / coordinates.gridSize,
      minY: area.bounds.y / coordinates.gridSize,
      maxX: (area.bounds.x + area.bounds.width) / coordinates.gridSize,
      maxY: (area.bounds.y + area.bounds.height) / coordinates.gridSize
    }]))
    : collectCellBounds(areaIds, raster.width, active);
  for (let index = 0; index < areaIds.length; index += 1) {
    const areaId = areaIds[index] ?? -1;
    const effects = active.get(areaId);
    const areaBounds = bounds.get(areaId);
    if (!effects || !areaBounds) continue;
    renderEffectPixel(raster.data, source, areaIds, raster.width, raster.height, index, areaId, areaBounds, effects, coordinates, boundaryGuard);
  }
}




function boundaryDistances(ids: Int16Array, width: number, height: number, range: number): Uint8Array {
  const limit = Math.min(254, range), distance = new Uint8Array(ids.length);
  distance.fill(255);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const i=y*width+x,id=ids[i];
    if (x && ids[i-1]!==id || y && ids[i-width]!==id || x+1<width && ids[i+1]!==id || y+1<height && ids[i+width]!==id) distance[i]=0;
    else {
      let d=255;
      if (x) d=Math.min(d,distance[i-1]!+1);
      if (y) {
        d=Math.min(d,distance[i-width]!+1);
        if (x) d=Math.min(d,distance[i-width-1]!+1);
        if (x+1<width) d=Math.min(d,distance[i-width+1]!+1);
      }
      distance[i]=d;
    }
  }
  for (let y=height-1;y>=0;y--) for (let x=width-1;x>=0;x--) {
    const i=y*width+x;
    let d=distance[i]!;
    if (x+1<width) d=Math.min(d,distance[i+1]!+1);
    if (y+1<height) {
      d=Math.min(d,distance[i+width]!+1);
      if (x) d=Math.min(d,distance[i+width-1]!+1);
      if (x+1<width) d=Math.min(d,distance[i+width+1]!+1);
    }
    distance[i]=d;
  }
  for (let i=0;i<distance.length;i++) distance[i]=distance[i]!<=limit ? 1 : 0;
  return distance;
}

interface CellBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function collectCellBounds(
  areaIds: Int16Array,
  width: number,
  active: ReadonlyMap<number, AreaEffects>
): Map<number, CellBounds> {
  const result = new Map<number, CellBounds>();
  for (let index = 0; index < areaIds.length; index += 1) {
    const id = areaIds[index] ?? -1;
    if (!active.has(id)) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    const bounds = result.get(id);
    if (!bounds) result.set(id, { minX: x, minY: y, maxX: x, maxY: y });
    else {
      bounds.minX = Math.min(bounds.minX, x);
      bounds.minY = Math.min(bounds.minY, y);
      bounds.maxX = Math.max(bounds.maxX, x);
      bounds.maxY = Math.max(bounds.maxY, y);
    }
  }
  return result;
}

function renderEffectPixel(
  target: Uint8ClampedArray,
  source: Uint8ClampedArray,
  areaIds: Int16Array,
  width: number,
  height: number,
  index: number,
  areaId: number,
  bounds: CellBounds,
  effects: AreaEffects,
  coordinates: AreaEffectRaster["coordinates"],
  boundaryGuard: Uint8Array | null
): void {
  const x = index % width;
  const y = Math.floor(index / width);
  const worldX = coordinates ? Math.floor(coordinates.x + (x + 0.5) * coordinates.step) : x;
  const worldY = coordinates ? Math.floor(coordinates.y + (y + 0.5) * coordinates.step) : y;
  
  
  const sampleX = coordinates ? coordinates.x + (x + 0.5) * coordinates.step : x;
  const sampleY = coordinates ? coordinates.y + (y + 0.5) * coordinates.step : y;
  let sampled = boundaryGuard?.[index] ? index
    : transformedIndex(sampleX, sampleY, width, height, areaId, areaIds, bounds, effects, index, coordinates);
  if (boundaryGuard?.[sampled]) sampled = index;
  let [r, g, b, a] = pixel(source, sampled);
  const blurRadius = Math.min(3, Math.round(effects.gaussianBlur / 8));
  if (blurRadius > 0) [r, g, b] = neighborhoodAverage(source, areaIds, width, height, sampled, areaId, blurRadius);

  if (effects.sharpen > 0 || effects.highPass > 0 || effects.emboss > 0 || effects.stylize > 0) {
    const neighbors = neighborhoodAverage(source, areaIds, width, height, sampled, areaId, 1);
    const detail: [number, number, number] = [r - neighbors[0], g - neighbors[1], b - neighbors[2]];
    if (effects.sharpen > 0) {
      r += detail[0] * effects.sharpen * 2.2;
      g += detail[1] * effects.sharpen * 2.2;
      b += detail[2] * effects.sharpen * 2.2;
    }
    if (effects.highPass > 0) {
      r = mix(r, 128 + detail[0] * 2, effects.highPass);
      g = mix(g, 128 + detail[1] * 2, effects.highPass);
      b = mix(b, 128 + detail[2] * 2, effects.highPass);
    }
    if (effects.emboss > 0) {
      const offset = samplePixel(source, areaIds, width, height, x - 1, y - 1, areaId, sampled);
      const luminance = 128 + ((r + g + b) - (offset[0] + offset[1] + offset[2])) / 3;
      r = mix(r, luminance, effects.emboss);
      g = mix(g, luminance, effects.emboss);
      b = mix(b, luminance, effects.emboss);
    }
    if (effects.stylize > 0) {
      const edge = Math.min(1, (Math.abs(detail[0]) + Math.abs(detail[1]) + Math.abs(detail[2])) / 72);
      const levels = 4 + Math.round((1 - effects.stylize) * 12);
      r = mix(r, Math.round(r / (255 / levels)) * (255 / levels) * (1 - edge * 0.25), effects.stylize);
      g = mix(g, Math.round(g / (255 / levels)) * (255 / levels) * (1 - edge * 0.25), effects.stylize);
      b = mix(b, Math.round(b / (255 / levels)) * (255 / levels) * (1 - edge * 0.25), effects.stylize);
    }
  }

  const exposure = 2 ** effects.exposure;
  r *= exposure;
  g *= exposure;
  b *= exposure;
  r = (r - 128) * effects.contrast + 128;
  g = (g - 128) * effects.contrast + 128;
  b = (b - 128) * effects.contrast + 128;

  const grain = effects.noise > 0 || effects.dustAndScratches > 0 ? hashNoise(worldX, worldY, areaId) - 0.5 : 0;
  if (effects.noise > 0) {
    const amount = grain * effects.noise * 96;
    r += amount;
    g += amount;
    b += amount;
  }
  if (effects.dustAndScratches > 0 && Math.abs(grain) > 0.48 - effects.dustAndScratches * 0.22) {
    const dust = grain > 0 ? 230 : 34;
    r = mix(r, dust, effects.dustAndScratches * 0.8);
    g = mix(g, dust, effects.dustAndScratches * 0.8);
    b = mix(b, dust, effects.dustAndScratches * 0.8);
  }
  if (effects.pointillize > 0) {
    const spacing = 2 + Math.round(effects.pointillize * 5);
    const centerDistance = Math.hypot((worldX % spacing) - spacing / 2, (worldY % spacing) - spacing / 2);
    const dot = centerDistance <= spacing * 0.32 ? 1.12 : 0.82;
    r = mix(r, r * dot, effects.pointillize);
    g = mix(g, g * dot, effects.pointillize);
    b = mix(b, b * dot, effects.pointillize);
  }
  if (effects.extrude > 0) {
    const offset = samplePixel(source, areaIds, width, height, x - 2, y + 2, areaId, sampled);
    r = mix(r, offset[0] * 0.72, effects.extrude * 0.65);
    g = mix(g, offset[1] * 0.72, effects.extrude * 0.65);
    b = mix(b, offset[2] * 0.72, effects.extrude * 0.65);
  }

  const targetOffset = index * 4;
  target[targetOffset] = clampByte(r);
  target[targetOffset + 1] = clampByte(g);
  target[targetOffset + 2] = clampByte(b);
  target[targetOffset + 3] = clampByte(a * effects.opacity);
}

function transformedIndex(
  x: number,
  y: number,
  width: number,
  height: number,
  areaId: number,
  areaIds: Int16Array,
  bounds: CellBounds,
  effects: AreaEffects,
  fallback: number,
  coordinates: AreaEffectRaster["coordinates"]
): number {
  if (!effects.stretch && !effects.squeeze && !effects.wave && !effects.ripple && !effects.distort) return fallback;
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  let sourceX = centerX + (x - centerX) / Math.max(0.2, 1 + effects.stretch * 0.75);
  let sourceY = centerY + (y - centerY) / Math.max(0.2, 1 - effects.squeeze * 0.72);
  if (effects.wave) sourceX += Math.sin(y * 0.42) * effects.wave * 5;
  if (effects.ripple) {
    const distance = Math.hypot(x - centerX, y - centerY);
    sourceX += Math.sin(distance * 0.7) * effects.ripple * 4;
    sourceY += Math.cos(distance * 0.7) * effects.ripple * 4;
  }
  if (effects.distort) {
    sourceX += (hashNoise(Math.floor(x), Math.floor(y), areaId) - 0.5) * effects.distort * 7;
    sourceY += (hashNoise(Math.floor(y), Math.floor(x), areaId + 17) - 0.5) * effects.distort * 7;
  }
  const candidateX = coordinates
    ? Math.floor((sourceX - coordinates.x) / coordinates.step)
    : Math.max(0, Math.min(width - 1, Math.round(sourceX)));
  const candidateY = coordinates
    ? Math.floor((sourceY - coordinates.y) / coordinates.step)
    : Math.max(0, Math.min(height - 1, Math.round(sourceY)));
  if (candidateX < 0 || candidateX >= width || candidateY < 0 || candidateY >= height) return fallback;
  const candidate = candidateY * width + candidateX;
  return areaIds[candidate] === areaId ? candidate : fallback;
}

function neighborhoodAverage(
  source: Uint8ClampedArray,
  areaIds: Int16Array,
  width: number,
  height: number,
  index: number,
  areaId: number,
  radius: number
): [number, number, number] {
  const centerX = index % width;
  const centerY = Math.floor(index / width);
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
    const y = centerY + offsetY;
    if (y < 0 || y >= height) continue;
    for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
      const x = centerX + offsetX;
      if (x < 0 || x >= width) continue;
      const candidate = y * width + x;
      if (areaIds[candidate] !== areaId) continue;
      const offset = candidate * 4;
      r += source[offset] ?? 0;
      g += source[offset + 1] ?? 0;
      b += source[offset + 2] ?? 0;
      count += 1;
    }
  }
  return count > 0 ? [r / count, g / count, b / count] : pixel(source, index).slice(0, 3) as [number, number, number];
}

function samplePixel(
  source: Uint8ClampedArray,
  areaIds: Int16Array,
  width: number,
  height: number,
  x: number,
  y: number,
  areaId: number,
  fallback: number
): [number, number, number, number] {
  if (x < 0 || x >= width || y < 0 || y >= height) return pixel(source, fallback);
  const index = y * width + x;
  return areaIds[index] === areaId ? pixel(source, index) : pixel(source, fallback);
}

function pixel(source: Uint8ClampedArray, index: number): [number, number, number, number] {
  const offset = index * 4;
  return [source[offset] ?? 0, source[offset + 1] ?? 0, source[offset + 2] ?? 0, source[offset + 3] ?? 255];
}

function hashNoise(x: number, y: number, seed: number): number {
  let value = Math.imul(x + 374761393, 668265263) ^ Math.imul(y + 1442695041, 2246822519) ^ Math.imul(seed + 31, 3266489917);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function mix(left: number, right: number, ratio: number): number {
  return left + (right - left) * Math.max(0, Math.min(1, ratio));
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}
