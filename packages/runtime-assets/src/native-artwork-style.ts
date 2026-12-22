import { nativeVisualBaseline, type NativeVisualSource, type MapStyle } from "@wc2/domain";
import { withNativeArtworkImage } from "./native-artwork-images";
import { yieldToBrowser } from './task-control';

export type Rgb = readonly [number, number, number];
export interface ArtworkMaterial {
  color: Rgb; texture: ImageData | null; textureMean: Rgb; textureWorldSize: number;
}
export interface ArtworkCoastRamp { land: Rgb[]; sea: Rgb[]; landExtent: number; seaExtent: number }
export interface NativeArtworkStyle {
  land: ArtworkMaterial; sea: ArtworkMaterial;
  border: Rgb; borderWidth: number; seaBorder: Rgb; seaBorderWidth: number;
  coast: Rgb; coastWidth: number; coastRamp: ArtworkCoastRamp | null;
}
type Histogram = Map<number, { count: number; r: number; g: number; b: number }>;
const profiles = new WeakMap<NativeVisualSource, Promise<NativeArtworkStyle>>();
export const rgbCss = (rgb: Rgb): string => `#${rgb.map(value => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
export const colorDistance = (a: Rgb, b: Rgb): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export function parseRgb(value: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (!hex) throw new Error(`Unsupported artwork color: ${value}`);
  const n = parseInt(hex[1]!, 16);
  return [n >> 16, n >> 8 & 255, n & 255];
}
const pause = yieldToBrowser;
function add(histogram: Histogram, color: Rgb): void {
  const key = (color[0] >> 4) * 256 + (color[1] >> 4) * 16 + (color[2] >> 4);
  const bin = histogram.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
  bin.count++; bin.r += color[0]; bin.g += color[1]; bin.b += color[2]; histogram.set(key, bin);
}
const average = (bin: { count: number; r: number; g: number; b: number }): Rgb => [bin.r / bin.count, bin.g / bin.count, bin.b / bin.count];
function dominant(histogram: Histogram, fallback: Rgb, other?: Histogram): Rgb {
  const total = [...histogram.values()].reduce((n, item) => n + item.count, 0);
  const otherTotal = other ? [...other.values()].reduce((n, item) => n + item.count, 0) : 0;
  let best: Rgb = fallback, bestScore = 0;
  for (const [key, bin] of histogram) {
    if (bin.count < Math.max(3, total * .003)) continue;
    const ownFrequency = bin.count / Math.max(1, total), otherFrequency = (other?.get(key)?.count ?? 0) / Math.max(1, otherTotal);
    const purity = ownFrequency / (ownFrequency + otherFrequency + 1e-9);
    const score = bin.count * (other ? .15 + purity * purity : 1);
    if (score > bestScore) { bestScore = score; best = average(bin); }
  }
  return best;
}
function median(values: number[], fallback: number): number {
  values.sort((a, b) => a - b);
  return values.length ? values[Math.floor(values.length / 2)]! : fallback;
}
function medianColor(colors: readonly Rgb[], fallback: Rgb): Rgb {
  return [0, 1, 2].map(channel => median(colors.map(color => color[channel]!), fallback[channel]!)) as unknown as Rgb;
}
export function nativeArtworkStyle(source: NativeVisualSource): Promise<NativeArtworkStyle> {
  let profile = profiles.get(source);
  if (!profile) { profile = sampleStyle(source); profiles.set(source, profile); profile.catch(() => profiles.delete(source)); }
  return profile;
}

export function seedNativeArtworkStyle(source: NativeVisualSource, profile: NativeArtworkStyle): void {
  profiles.set(source, Promise.resolve(profile));
}

async function sampleStyle(source: NativeVisualSource): Promise<NativeArtworkStyle> {
  const baseline = nativeVisualBaseline(source), grid = source.gridSize;
  const terrain = new Map(baseline.areas.map(area => [area.id, area.terrain]));
  const columns = source.width / grid, rows = source.height / grid;
  const idAt = (x: number, y: number): number => {
    if (source.wrapX) x = (x % source.width + source.width) % source.width;
    return x < 0 || y < 0 || x >= source.width || y >= source.height ? -1 : source.areaIds[Math.floor(y / grid) * columns + Math.floor(x / grid)] ?? -1;
  };
  const kindAt = (x: number, y: number) => terrain.get(idAt(x, y));
  const land: Histogram = new Map(), sea: Histogram = new Map();
  const borders: Histogram[] = [new Map(), new Map(), new Map()];
  const widths: number[][] = [[], [], []];
  const files = new Map(source.files.map(file => [file.name, file]));
  const tileColumns = Math.ceil(source.width / 500), tileRows = Math.ceil(source.height / 500);
  const candidates = new Map<number, number>();
  for (let y = 1; y < rows - 1; y += Math.max(1, Math.floor(rows / 64))) {
    for (let x = 1; x < columns - 1; x += Math.max(1, Math.floor(columns / 128))) {
      const id = source.areaIds[y * columns + x]!;
      if (id < 0) continue;
      const tile = Math.floor(y * grid / 500) * tileColumns + Math.floor(x * grid / 500) + 1;
      candidates.set(tile, (candidates.get(tile) ?? 0) | (terrain.get(id) === "sea" ? 2 : 1));
    }
  }
  const chosen: number[] = [];
  for (const mask of [3, 2, 1]) {
    const list = [...candidates].filter(([, value]) => value === mask).map(([id]) => id);
    for (let i = 0; i < Math.min(8, list.length); i++) chosen.push(list[Math.floor(i * list.length / Math.min(8, list.length))]!);
  }
  if (!chosen.length && tileColumns * tileRows) chosen.push(1);
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Cannot allocate artwork sampler");
  const load = async (tile: number, fullResolution: boolean) => {
    const file = files.get(`map${source.mapId}_${tile}@2x.webp`)
      ?? files.get(`map${source.mapId}_${tile}@2x.png`)
      ?? files.get(`map${source.mapId}_${tile}.webp`)
      ?? files.get(`map${source.mapId}_${tile}.png`);
    if (!file) throw new Error("Missing native artwork tile");
    const density = fullResolution && file.name.includes("@2x") ? 2 : 1;
    await withNativeArtworkImage(file, bitmap => {
      canvas.width = canvas.height = 512 * density; context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    });
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const pixel = (x: number, y: number): Rgb => {
      const px = Math.max(0, Math.min(pixels.width - 1, (x + 6) * density)), py = Math.max(0, Math.min(pixels.height - 1, (y + 6) * density));
      const ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
      const p = (iy * pixels.width + ix) * 4, right = ix + 1 < pixels.width ? 4 : 0, down = iy + 1 < pixels.height ? pixels.width * 4 : 0;
      if (!fx && !fy) return [pixels.data[p]!, pixels.data[p + 1]!, pixels.data[p + 2]!];
      return [0, 1, 2].map(c => (pixels.data[p + c]! * (1 - fx) + pixels.data[p + right + c]! * fx) * (1 - fy)
        + (pixels.data[p + down + c]! * (1 - fx) + pixels.data[p + down + right + c]! * fx) * fy) as unknown as Rgb;
    };
    return { pixel, density, ox: (tile - 1) % tileColumns * 500, oy: Math.floor((tile - 1) / tileColumns) * 500 };
  };
  const patches: Record<"land" | "sea", { score: number; texture: ImageData | null; mean: Rgb; worldSize: number }> = {
    land: { score: Infinity, texture: null, mean: [0, 0, 0], worldSize: 32 }, sea: { score: Infinity, texture: null, mean: [0, 0, 0], worldSize: 32 }
  };
  const radius = 32;
  const coastSamples: { land: Rgb[][]; sea: Rgb[][] } = {
    land: Array.from({ length: radius + 1 }, () => []), sea: Array.from({ length: radius + 1 }, () => [])
  };
  let coastCount = 0;
  const coastProfiles: { land: Rgb[]; sea: Rgb[] }[] = [];
  try {
    
    for (const tile of chosen) {
      const { pixel, ox, oy } = await load(tile, false);
      for (let y = 8; y < Math.min(492, source.height - oy); y += 4) for (let x = 8; x < Math.min(492, source.width - ox); x += 4) {
        const kind = kindAt(ox + x, oy + y);
        if (!kind || [kindAt(ox + x - 4, oy + y), kindAt(ox + x + 4, oy + y), kindAt(ox + x, oy + y - 4), kindAt(ox + x, oy + y + 4)].some(other => other !== kind)) continue;
        add(kind === "land" ? land : sea, pixel(x, y));
      }
      await pause();
    }
    const colors = { land: dominant(land, parseRgb(baseline.style.landColor), sea), sea: dominant(sea, parseRgb(baseline.style.oceanColor), land) };
    const separable = colorDistance(colors.land, colors.sea) > 45;
    for (const tile of chosen) {
      const { pixel, ox, oy, density } = await load(tile, true);
      let sliceStart = performance.now();
      for (const kind of ["land", "sea"] as const) {
        const other = kind === "land" ? "sea" : "land";
        for (const size of [128, 64, 32, 16]) {
          const half = size / 2;
          for (let y = half; y < Math.min(500 - half, source.height - oy - half); y += 32) {
            for (let x = half; x < Math.min(500 - half, source.width - ox - half); x += 32) {
              if (kindAt(ox + x, oy + y) !== kind || colorDistance(pixel(x, y), colors[kind]) > 35) continue;
              
              
              const patchId = idAt(ox + x, oy + y);
              let crossesBoundary = false;
              for (let dy = -half - grid * 2; dy <= half + grid * 2 && !crossesBoundary; dy += grid) {
                for (let dx = -half - grid * 2; dx <= half + grid * 2; dx += grid) {
                  if (idAt(ox + x + dx, oy + y + dy) !== patchId) { crossesBoundary = true; break; }
                }
              }
              if (crossesBoundary) continue;
              let count = 0, sumR = 0, sumG = 0, sumB = 0, squared = 0, bad = 0;
              for (let dy = -half; dy < half; dy += 2) for (let dx = -half; dx < half; dx += 2) {
                const color = pixel(x + dx, y + dy), distance = colorDistance(color, colors[kind]);
                if (kindAt(ox + x + dx, oy + y + dy) !== kind || distance > 55
                  || separable && colorDistance(color, colors[other]) + 12 < distance) bad++;
                count++; sumR += color[0]; sumG += color[1]; sumB += color[2]; squared += distance * distance;
              }
              if (bad > count * .005) continue;
              const mean: Rgb = [sumR / count, sumG / count, sumB / count];
              const score = colorDistance(mean, colors[kind]) + Math.sqrt(squared / count) * .15 + 128 / size;
              if (score >= patches[kind].score) continue;
              patches[kind] = { score, mean, worldSize: size,
                texture: context.getImageData((x - half + 6) * density, (y - half + 6) * density, size * density, size * density) };
            }
            if (performance.now() - sliceStart > 8) { await pause(); sliceStart = performance.now(); }
          }
        }
      }
      
      for (let y = Math.ceil((oy + 40) / grid) * grid; y < Math.min(oy + 460, source.height - grid); y += grid * 2) {
        for (let x = Math.ceil((ox + 40) / grid) * grid; x < Math.min(ox + 460, source.width - grid); x += grid * 2) {
          for (const vertical of [true, false]) {
            const cx = x + (vertical ? 0 : grid / 2), cy = y + (vertical ? grid / 2 : 0);
            const a = idAt(cx - (vertical ? grid / 2 : 0), cy - (vertical ? 0 : grid / 2));
            const b = idAt(cx + (vertical ? grid / 2 : 0), cy + (vertical ? 0 : grid / 2));
            if (a < 0 || b < 0 || a === b) continue;
            const ta = terrain.get(a)!, tb = terrain.get(b)!, kind = ta !== tb ? 2 : ta === "sea" ? 1 : 0;
            let nx = vertical ? 1 : 0, ny = vertical ? 0 : 1;
            if (kind === 2) {
              const water = (px: number, py: number): number => kindAt(px, py) === "sea" ? 1 : 0;
              const gx = water(cx + grid, cy) - water(cx - grid, cy), gy = water(cx, cy + grid) - water(cx, cy - grid);
              const length = Math.hypot(gx, gy);
              if (length) { nx = gx / length; ny = gy / length; }
              else if (tb === "land") { nx = -nx; ny = -ny; }
            }
            const at = (distance: number): Rgb => pixel(cx - ox + nx * distance, cy - oy + ny * distance);
            if (kind !== 2 && (kindAt(cx - nx * 16, cy - ny * 16) !== ta || kindAt(cx + nx * 16, cy + ny * 16) !== ta)) continue;
            let center = 0, strongest = -Infinity;
            for (let d = -grid / 2; d <= grid / 2; d++) {
              const color = at(d), strength = kind === 2 ? -(color[0] + color[1] + color[2]) : colorDistance(color, colors[ta]);
              if (strength > strongest) { strongest = strength; center = d; }
            }
            const core = at(center), start = at(-16), end = at(16);
            if (colorDistance(core, start) < 25 || colorDistance(core, end) < 25) continue;
            let left = center, right = center;
            const halfContrast = Math.min(colorDistance(core, start), colorDistance(core, end)) / 2;
            while (left > -16 && colorDistance(at(left - .25), core) < halfContrast) left -= .25;
            while (right < 16 && colorDistance(at(right + .25), core) < halfContrast) right += .25;
            if (right - left < .25 || right - left > 24) continue;
            center = (left + right) / 2;
            add(borders[kind]!, core); widths[kind]!.push(right - left + .25);
            if (kind !== 2 || coastCount >= 512) continue;
            if (colorDistance(at(center - 12), colors.land) > 80 || colorDistance(at(center + 12), colors.sea) > 80) continue;
            coastCount++;
            const transect = { land: [] as Rgb[], sea: [] as Rgb[] };
            for (const side of ["land", "sea"] as const) for (let d = 0; d <= radius; d++) {
              const distance = center + (side === "land" ? -d : d);
              if (d > 6 && kindAt(cx + nx * distance, cy + ny * distance) !== side) break;
              coastSamples[side][d]!.push(at(distance));
              transect[side].push(at(distance));
            }
            if (transect.land.length === radius + 1 && transect.sea.length === radius + 1) coastProfiles.push(transect);
          }
        }
        if (performance.now() - sliceStart > 8) { await pause(); sliceStart = performance.now(); }
      }
      await pause();
    }
    const coast = dominant(borders[2]!, parseRgb(baseline.style.coastColor));
    const makeRamp = (kind: "land" | "sea"): Rgb[] => {
      const anchors: { distance: number; color: Rgb }[] = [{ distance: 0, color: coast }];
      for (let distance = 1; distance <= radius; distance++) {
        const compatible = coastSamples[kind][distance]!.filter(color => distance > 3 || colorDistance(color, coast) < 65);
        if (compatible.length >= 6) anchors.push({ distance, color: medianColor(compatible, colors[kind]) });
      }
      if (anchors.at(-1)!.distance < radius) anchors.push({ distance: radius, color: colors[kind] });
      let next = 1;
      const curve = Array.from({ length: radius + 1 }, (_, distance): Rgb => {
        while (next < anchors.length - 1 && anchors[next]!.distance < distance) next++;
        const a = anchors[next - 1]!, b = anchors[next]!, t = (distance - a.distance) / (b.distance - a.distance);
        return a.color.map((value, c) => value * (1 - t) + b.color[c]! * t) as unknown as Rgb;
      });
      return curve.map((color, distance) => distance === 0 || distance === radius ? color
        : color.map((value, c) => (curve[distance - 1]![c]! + value * 2 + curve[distance + 1]![c]!) / 4) as unknown as Rgb);
    };
    const extent = (curve: Rgb[], color: Rgb, kind: "land" | "sea"): number => {
      let last = 2;
      for (let i = 2; i < curve.length; i++) if (colorDistance(curve[i]!, color) > 12 && coastSamples[kind][i]!.length >= 6) last = i;
      return Math.min(radius, last + 3);
    };
    let landRamp = makeRamp("land"), seaRamp = makeRamp("sea");
    
    const representative = coastProfiles.map(candidate => ({ candidate, score: (["land", "sea"] as const).reduce((sum, kind) =>
      sum + candidate[kind].reduce((s, color, d) => s + colorDistance(color, (kind === "land" ? landRamp : seaRamp)[d]!), 0), 0) }))
      .sort((a, b) => a.score - b.score)[0]?.candidate;
    if (representative) { landRamp = representative.land; seaRamp = representative.sea; }
    return {
      land: { color: colors.land, texture: patches.land.texture, textureMean: patches.land.texture ? patches.land.mean : colors.land, textureWorldSize: patches.land.worldSize },
      sea: { color: colors.sea, texture: patches.sea.texture, textureMean: patches.sea.texture ? patches.sea.mean : colors.sea, textureWorldSize: patches.sea.worldSize },
      border: dominant(borders[0]!, parseRgb(baseline.style.borderColor)), borderWidth: median(widths[0]!, baseline.style.borderWidth),
      seaBorder: dominant(borders[1]!, parseRgb(baseline.style.seaBorderColor)), seaBorderWidth: median(widths[1]!, baseline.style.seaBorderWidth),
      coast, coastWidth: median(widths[2]!, baseline.style.coastWidth),
      coastRamp: coastCount >= 6 ? { land: landRamp, sea: seaRamp, landExtent: extent(landRamp, colors.land, "land"), seaExtent: extent(seaRamp, colors.sea, "sea") } : null
    };
  } finally { canvas.width = canvas.height = 0; }
}

export function sampledArtworkMapStyle(profile: NativeArtworkStyle): Partial<MapStyle> {
  return { landColor: rgbCss(profile.land.color), oceanColor: rgbCss(profile.sea.color),
    borderColor: rgbCss(profile.border), borderWidth: Math.min(20, profile.borderWidth),
    seaBorderColor: rgbCss(profile.seaBorder), seaBorderWidth: Math.min(20, profile.seaBorderWidth),
    coastColor: rgbCss(profile.coast), coastWidth: profile.coastWidth };
}
