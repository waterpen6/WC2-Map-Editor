import { t } from '@wc2/i18n';
import type { Rgb } from './types';
import { sourceStrokeBarriers } from './source-strokes';
import { inferSeaSources } from './terrain-classification';
import type { TerrainColorMode } from '@wc2/domain';
import { bridgeSourceWater } from './source-water-bridges';

export interface SourceFillRegions {
  labels: Int32Array;
  sizes: number[];
  palette: Rgb[];
  fills: Rgb[];
  fillByRegion: number[];
  sourceRegionByRegion?: number[];
  seaFills: Set<number>;
  barriers: Uint8Array;
  pixelFills: Int16Array;
}

interface SourceFillAnalysis {
  image: ImageData;
  threshold: number;
  terrainColorMode: TerrainColorMode;
  paletteTolerance: number;
  fills: Rgb[];
  nearest: Int16Array;
  inkStrength: Float32Array;
  smoothedStrength: Float32Array;
  confident: Uint8Array;
}

export interface SourceFillCache {
  palette?: { image: ImageData; threshold: number; terrainColorMode: TerrainColorMode; tolerance: number; fills: Rgb[] };
  analysis?: SourceFillAnalysis;
  regions?: { tolerance: number; terrainColorMode: TerrainColorMode; source: SourceFillRegions };
}

export function cachedSourcePalette(image:ImageData,threshold:number,cache:SourceFillCache,terrainColorMode:TerrainColorMode='light-land',tolerance=18):Rgb[] {
  const paletteTolerance=Math.min(18,tolerance);
  if(cache.palette?.image===image&&cache.palette.threshold===threshold&&cache.palette.terrainColorMode===terrainColorMode
    &&cache.palette.tolerance===paletteTolerance)return cache.palette.fills;
  const fills=fillPalette(image,threshold,terrainColorMode,paletteTolerance);
  cache.palette={image,threshold,terrainColorMode,tolerance:paletteTolerance,fills};return fills;
}

function squared(r: number, g: number, b: number, color: Rgb): number {
  return (r - color.r) ** 2 + (g - color.g) ** 2 + (b - color.b) ** 2;
}

function fillPalette(image: ImageData, threshold: number, terrainColorMode: TerrainColorMode, tolerance: number): Rgb[] {
  const { width, height, data } = image;
  
  const shift=Math.max(0,Math.floor(Math.log2(Math.max(1,tolerance*8/18))));
  const histogram=new Map<number,{count:number;r:number;g:number;b:number}>();
  for (let y = 1; y + 1 < height; y++) for (let x = 1; x + 1 < width; x++) {
    const cell = y * width + x, p = cell * 4;
    if (data[p + 3]! <= threshold) continue;
    let flat = true;
    for (const neighbor of [cell - 1, cell + 1, cell - width, cell + width]) {
      const q = neighbor * 4;
      if (data[q + 3]! <= threshold || (data[p]! - data[q]!) ** 2
        + (data[p + 1]! - data[q + 1]!) ** 2 + (data[p + 2]! - data[q + 2]!) ** 2 > 36) {
        flat = false; break;
      }
    }
    if (!flat) continue;
    const key = (data[p]! >> shift) * 65536 + (data[p + 1]! >> shift) * 256 + (data[p + 2]! >> shift);
    const entry=histogram.get(key);
    if(entry){entry.count++;entry.r+=data[p]!;entry.g+=data[p+1]!;entry.b+=data[p+2]!;}
    else histogram.set(key,{count:1,r:data[p]!,g:data[p+1]!,b:data[p+2]!});
  }
  const minimum = Math.max(16, Math.ceil(width * height * 0.0001));
  const fills: Rgb[] = [];
  const separation = tolerance ** 2;
  for (const {count,r,g,b} of [...histogram.values()].sort((a,b)=>b.count-a.count)) {
    if (count < minimum) break;
    const color = { r:r/count,g:g/count,b:b/count,a:255 };
    if (!fills.some(fill => squared(color.r, color.g, color.b, fill) < separation)) fills.push(color);
    if (fills.length === 64) break;
  }
  if (!fills.length) throw new Error(t('error.imageStrictRegions'));
  
  
  
  if(terrainColorMode!=='dark-land'&&fills.some(c=>c.b-c.r>12&&c.b>c.g)
    &&fills.some(c=>Math.min(c.r,c.g,c.b)>180)) {
    return fills.filter(color=>{
      if(Math.max(color.r,color.g,color.b)>64||Math.max(color.r,color.g,color.b)-Math.min(color.r,color.g,color.b)>16)return true;
      const heights=new Uint32Array(width);
      for(let y=0;y<height;y++){
        let run=0;
        for(let x=0;x<width;x++){
          const p=(y*width+x)*4;
          heights[x]=data[p+3]!>threshold&&squared(data[p]!,data[p+1]!,data[p+2]!,color)<18**2?heights[x]!+1:0;
          run=heights[x]!>=7?run+1:0;
          if(run>=7)return true;
        }
      }
      return false;
    });
  }
  return fills;
}

function analyzeSourceFills(image: ImageData, threshold: number, terrainColorMode: TerrainColorMode, paletteTolerance: number): SourceFillAnalysis {
  const { width, height, data } = image;
  const fills = fillPalette(image, threshold, terrainColorMode, paletteTolerance);
  const nearest = new Int16Array(width * height).fill(-1);
  const inkStrength = new Float32Array(nearest.length);
  const confident = new Uint8Array(nearest.length);
  const smoothedStrength = new Float32Array(nearest.length);
  let transparent = false;
  const pixelCache = new Map<number, { fill: number; confident: number; strength: number }>();
  for (let cell = 0; cell < nearest.length; cell++) {
    const p = cell * 4;
    if (data[p + 3]! <= threshold) { transparent = true; continue; }
    const pixelKey = data[p]! * 65536 + data[p + 1]! * 256 + data[p + 2]!;
    const cached = pixelCache.get(pixelKey);
    if (cached) { nearest[cell] = cached.fill; confident[cell] = cached.confident; inkStrength[cell] = cached.strength; continue; }
    let best = Infinity, classified = -1, shadeCost = Infinity;
    for (let i = 0; i < fills.length; i++) {
      const color = fills[i]!;
      const cost = squared(data[p]!, data[p + 1]!, data[p + 2]!, color);
      best = Math.min(best, cost);
      const magnitude = color.r ** 2 + color.g ** 2 + color.b ** 2;
      const factor = magnitude === 0 ? 1 : Math.max(.2, Math.min(1.05,
        (data[p]! * color.r + data[p + 1]! * color.g + data[p + 2]! * color.b) / magnitude));
      const normalized = (data[p]! - color.r * factor) ** 2 + (data[p + 1]! - color.g * factor) ** 2
        + (data[p + 2]! - color.b * factor) ** 2 + ((1 - factor) * Math.max(color.r, color.g, color.b) * .08) ** 2;
      if (normalized < shadeCost) { shadeCost = normalized; classified = i; }
    }
    nearest[cell] = classified;
    
    
    const fill = fills[classified]!;
    
    
    const water=(r:number,g:number,b:number)=>b-r-Math.max(0,g-b)*2;
    confident[cell] = Number(best <= 36 || water(fill.r,fill.g,fill.b)>12
      && water(data[p]!,data[p+1]!,data[p+2]!)>8 && shadeCost<=36);
    inkStrength[cell] = Math.max(0, (fill.r - data[p]! + fill.g - data[p + 1]! + fill.b - data[p + 2]!) / 3);
    if (pixelCache.size < 65536) pixelCache.set(pixelKey, { fill: classified, confident: confident[cell]!, strength: inkStrength[cell]! });
  }
  if(terrainColorMode!=='dark-land')bridgeSourceWater(image,fills,nearest,confident,inkStrength);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const cell = y * width + x;
    if (nearest[cell]! < 0) continue;
    if (!transparent && x > 0 && x + 1 < width && y > 0 && y + 1 < height) {
      smoothedStrength[cell] = (inkStrength[cell-width-1]! + inkStrength[cell-width]! * 2 + inkStrength[cell-width+1]!
        + inkStrength[cell-1]! * 2 + inkStrength[cell]! * 4 + inkStrength[cell+1]! * 2
        + inkStrength[cell+width-1]! + inkStrength[cell+width]! * 2 + inkStrength[cell+width+1]!) / 16;
      continue;
    }
    let sum = 0, weight = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = Math.max(0, Math.min(width - 1, x + dx)), ny = Math.max(0, Math.min(height - 1, y + dy));
      if (nearest[ny * width + nx]! < 0) continue;
      const w = (dx ? 1 : 2) * (dy ? 1 : 2);
      sum += inkStrength[ny * width + nx]! * w; weight += w;
    }
    smoothedStrength[cell] = sum / weight;
  }
  return { image, threshold, terrainColorMode, paletteTolerance, fills, nearest, inkStrength, smoothedStrength, confident };
}

 
function inkTolerance(tolerance:number):number {
  return tolerance<=18?tolerance/6:3+(tolerance-18)*252/237;
}

 
function groupedFills(fills:Rgb[],sea:Set<number>,tolerance:number):number[] {
  const representatives:number[]=[];
  return fills.map((color,id)=>{
    const match=representatives.find(other=>sea.has(other)===sea.has(id)
      &&squared(color.r,color.g,color.b,fills[other]!)<tolerance**2);
    if(match!==undefined)return match;
    representatives.push(id);return id;
  });
}

 
export function recognizeSourceFills(image: ImageData, threshold: number, tolerance: number,
  terrainColorMode: TerrainColorMode = 'light-land', cache?: SourceFillCache): SourceFillRegions {
  let analysis = cache?.analysis;
  const paletteTolerance=Math.min(18,tolerance);
  if (!analysis || analysis.image !== image || analysis.threshold !== threshold || analysis.terrainColorMode!==terrainColorMode
    ||analysis.paletteTolerance!==paletteTolerance) {
    analysis = analyzeSourceFills(image, threshold, terrainColorMode,paletteTolerance);
    if (cache) { cache.analysis = analysis; delete cache.regions; }
  }
  if (cache?.regions?.tolerance === tolerance && cache.regions.terrainColorMode === terrainColorMode) return cache.regions.source;
  if (cache) delete cache.regions;
  const { width, height, data } = image;
  const { fills, inkStrength, smoothedStrength, confident } = analysis;
  
  
  const terrainGroups=groupedFills(fills,new Set(),18);
  const terrainPixels=terrainGroups.some((id,i)=>id!==i)
    ?Int16Array.from(analysis.nearest,id=>id<0?id:terrainGroups[id]!):analysis.nearest;
  const terrainSea=inferSeaSources(terrainPixels,fills,width,height,terrainColorMode);
  const seaFills=new Set(fills.flatMap((_,id)=>terrainSea.has(terrainGroups[id]!)?[id]:[]));
  const groups=groupedFills(fills,seaFills,tolerance);
  const nearest=tolerance>18?Int16Array.from(analysis.nearest,id=>id<0?id:groups[id]!):analysis.nearest;
  const ink = new Uint8Array(nearest.length);
  const inkNoiseThreshold = inkTolerance(tolerance);
  for (let cell = 0; cell < ink.length; cell++) {
    
    ink[cell] = Number(nearest[cell]! >= 0 && inkNoiseThreshold<255 && smoothedStrength[cell]! >= inkNoiseThreshold
      && inkStrength[cell]! > inkNoiseThreshold / 3);
  }
  const barriers = sourceStrokeBarriers(ink, nearest, width, height);
  const separatesFill = new Uint8Array(nearest.length);
  for (let cell = 0; cell < nearest.length; cell++) {
    const p = cell * 4;
    separatesFill[cell] = Number(barriers[cell] === 1 && !(seaFills.has(nearest[cell]!)&&confident[cell]&&inkStrength[cell]===0) && (!seaFills.has(nearest[cell]!)
      || Math.max(data[p]!, data[p + 1]!, data[p + 2]!) - Math.min(data[p]!, data[p + 1]!, data[p + 2]!) <= 16));
  }
  const labels = new Int32Array(nearest.length).fill(-1);
  const queue = new Int32Array(nearest.length);
  const sizes: number[] = [], palette: Rgb[] = [], fillByRegion: number[] = [];
  const offsets = [-1, 1, -width, width];
  for (let start = 0; start < labels.length; start++) {
    if (separatesFill[start] || nearest[start]! < 0) continue;
    const fill = nearest[start]!;
    let head = 0, tail = 1, hasCore = false;
    queue[0] = start; separatesFill[start] = 2;
    while (head < tail) {
      const cell = queue[head++]!; hasCore ||= confident[cell] === 1;
      const x = cell % width;
      for (let direction = 0; direction < 4; direction++) {
        const n = cell + offsets[direction]!;
        if (direction === 0 && x === 0 || direction === 1 && x + 1 === width || n < 0 || n >= labels.length) continue;
        if (separatesFill[n] || nearest[n] !== fill) continue;
        separatesFill[n] = 2; queue[tail++] = n;
      }
    }
    if (!hasCore && seaFills.has(fill)) continue;
    const region = sizes.length;
    for (let i = 0; i < tail; i++) labels[queue[i]!] = region;
    sizes.push(tail); palette.push(fills[fill]!); fillByRegion.push(fill);
  }
  let head = 0, tail = 0;
  for (let cell = 0; cell < labels.length; cell++) {
    if (labels[cell]! < 0) continue;
    const x = cell % width;
    const edge = x > 0 && labels[cell - 1]! < 0 && nearest[cell - 1]! >= 0
      || x + 1 < width && labels[cell + 1]! < 0 && nearest[cell + 1]! >= 0
      || cell >= width && labels[cell - width]! < 0 && nearest[cell - width]! >= 0
      || cell + width < labels.length && labels[cell + width]! < 0 && nearest[cell + width]! >= 0;
    if (edge) queue[tail++] = cell;
  }
  while (head < tail) {
    const cell = queue[head++]!, region = labels[cell]!;
    const x = cell % width;
    for (let direction = 0; direction < 4; direction++) {
      const n = cell + offsets[direction]!;
      if (direction === 0 && x === 0 || direction === 1 && x + 1 === width || n < 0 || n >= labels.length) continue;
      if (labels[n]! >= 0 || nearest[n]! < 0) continue;
      labels[n] = region; sizes[region]!++; queue[tail++] = n;
    }
  }
  for (let start = 0; start < labels.length; start++) {
    if (labels[start]! >= 0 || nearest[start]! < 0) continue;
    const region = sizes.length, fill = nearest[start]!;
    head = 0; tail = 1; queue[0] = start; labels[start] = region;
    while (head < tail) {
      const cell = queue[head++]!, x = cell % width;
      for (let direction = 0; direction < 4; direction++) {
        const n = cell + offsets[direction]!;
        if (direction === 0 && x === 0 || direction === 1 && x + 1 === width || n < 0 || n >= labels.length) continue;
        if (labels[n]! >= 0 || nearest[n]! < 0) continue;
        labels[n] = region; queue[tail++] = n;
      }
    }
    sizes.push(tail); palette.push(fills[fill]!); fillByRegion.push(fill);
  }
  if (sizes.length === 0) throw new Error(t('error.imageStrictRegions'));
  for (let cell = 0; cell < labels.length; cell++) {
    if (nearest[cell]! >= 0 && labels[cell]! < 0) throw new Error(t('error.imageStrictRegions'));
  }
  const source = { labels, sizes, palette, fills, fillByRegion, seaFills, barriers, pixelFills: nearest };
  if (cache) cache.regions = { tolerance, terrainColorMode, source };
  return source;
}
