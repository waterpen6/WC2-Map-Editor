import type { Rgb, RgbBuffer, RgbSource } from "./types";

const MAX_TRAINING_COLORS = 32768;
const FEATURE_CONTRAST_THRESHOLD_SQUARED = 24 * 24;
const PACKED_COLOR_SCALE = 256;

class PackedRgbBuffer implements RgbBuffer {
  private readonly values: Uint16Array;

  constructor(readonly length: number, values?: Uint16Array) {
    this.values = values ?? new Uint16Array(length * 4);
  }

  colorAt(index: number): Rgb {
    const offset = index * 4;
    return {
      r: (this.values[offset] ?? 0) / PACKED_COLOR_SCALE,
      g: (this.values[offset + 1] ?? 0) / PACKED_COLOR_SCALE,
      b: (this.values[offset + 2] ?? 0) / PACKED_COLOR_SCALE,
      a: (this.values[offset + 3] ?? 0) / PACKED_COLOR_SCALE
    };
  }

  setColor(index: number, color: Rgb): void {
    const offset = index * 4;
    this.values[offset] = packColorComponent(color.r);
    this.values[offset + 1] = packColorComponent(color.g);
    this.values[offset + 2] = packColorComponent(color.b);
    this.values[offset + 3] = packColorComponent(color.a);
  }

  slice(): RgbBuffer {
    return new PackedRgbBuffer(this.length, this.values.slice());
  }

  *[Symbol.iterator](): IterableIterator<Rgb> {
    for (let index = 0; index < this.length; index += 1) yield this.colorAt(index);
  }
}

 
class ResampledRgbBuffer implements RgbBuffer {
  readonly length: number;
  private readonly modified = new Map<number, RgbBuffer>();
  private readonly columns: Float64Array;
  private readonly rows: Float64Array;

  constructor(private readonly image: ImageData, private readonly width: number,
    private readonly height: number, private readonly interpolate: boolean) {
    this.length = width * height;
    const coordinate = (index: number, source: number, target: number): number => interpolate
      ? Math.max(0, Math.min(source - 1, (index + 0.5) * source / target - 0.5))
      : Math.floor(index * source / target);
    this.columns = Float64Array.from({ length: width }, (_, x) => coordinate(x, image.width, width));
    this.rows = Float64Array.from({ length: height }, (_, y) => coordinate(y, image.height, height));
  }

  colorAt(index: number): Rgb {
    const block = this.modified.size > 0 ? this.modified.get(Math.floor(index / 4096)) : undefined;
    if (block) return block.colorAt(index % 4096);
    const sx = this.columns[index % this.width]!, sy = this.rows[Math.floor(index / this.width)]!;
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    if (!this.interpolate) return readPixel(this.image.data, this.image.width, x0, y0);
    const x1 = Math.min(this.image.width - 1, x0 + 1), y1 = Math.min(this.image.height - 1, y0 + 1);
    const fx = sx - x0, fy = sy - y0, data = this.image.data;
    const a = (y0 * this.image.width + x0) * 4, b = (y0 * this.image.width + x1) * 4;
    const c = (y1 * this.image.width + x0) * 4, d = (y1 * this.image.width + x1) * 4;
    const component = (channel: number): number => packColorComponent(
      (data[a + channel]! * (1 - fx) + data[b + channel]! * fx) * (1 - fy)
      + (data[c + channel]! * (1 - fx) + data[d + channel]! * fx) * fy) / PACKED_COLOR_SCALE;
    return { r: component(0), g: component(1), b: component(2), a: component(3) };
  }

  setColor(index: number, color: Rgb): void {
    const blockId = Math.floor(index / 4096), start = blockId * 4096;
    let block = this.modified.get(blockId);
    if (!block) {
      block = new PackedRgbBuffer(Math.min(4096, this.length - start));
      for (let cell = 0; cell < block.length; cell++) block.setColor(cell, this.colorAt(start + cell));
      this.modified.set(blockId, block);
    }
    block.setColor(index % 4096, color);
  }

  slice(): RgbBuffer {
    const result = new ResampledRgbBuffer(this.image, this.width, this.height, this.interpolate);
    for (const [id, block] of this.modified) result.modified.set(id, block.slice());
    return result;
  }

  *[Symbol.iterator](): IterableIterator<Rgb> {
    for (let index = 0; index < this.length; index++) yield this.colorAt(index);
  }
}

function packColorComponent(value: number): number {
  return Math.round(Math.max(0, Math.min(255, value)) * PACKED_COLOR_SCALE);
}

export function colorAt(colors: RgbSource, index: number): Rgb {
  return Array.isArray(colors)
    ? (colors[index] ?? { r: 0, g: 0, b: 0, a: 0 })
    : (colors as RgbBuffer).colorAt(index);
}

export function setColorAt(colors: RgbSource, index: number, color: Rgb): void {
  if (Array.isArray(colors)) {
    (colors as Rgb[])[index] = color;
    return;
  }
  (colors as RgbBuffer).setColor(index, color);
}

function readPixel(data: Uint8ClampedArray, width: number, x: number, y: number): Rgb {
  const index = (y * width + x) * 4;
  return {
    r: data[index] ?? 0,
    g: data[index + 1] ?? 0,
    b: data[index + 2] ?? 0,
    a: data[index + 3] ?? 0
  };
}

function averageRegion(image: ImageData, startX: number, startY: number, endX: number, endY: number): Rgb {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  let count = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const pixel = readPixel(image.data, image.width, x, y);
      r += pixel.r;
      g += pixel.g;
      b += pixel.b;
      a += pixel.a;
      count += 1;
    }
  }
  const divisor = Math.max(1, count);
  return { r: r / divisor, g: g / divisor, b: b / divisor, a: a / divisor };
}

export function sampleGridColors(image: ImageData, width: number, height: number, interpolate = false): RgbBuffer {
  if (width >= image.width && height >= image.height) {
    return new ResampledRgbBuffer(image, width, height, interpolate);
  }
  const colors = new PackedRgbBuffer(width * height);
  if (interpolate && (width > image.width || height > image.height)) {
    
    const columns = Float64Array.from({ length: width }, (_, x) =>
      Math.max(0, Math.min(image.width - 1, (x + 0.5) * image.width / width - 0.5)));
    for (let y = 0; y < height; y++) {
      const sy = Math.max(0, Math.min(image.height - 1, (y + 0.5) * image.height / height - 0.5));
      const y0 = Math.floor(sy), y1 = Math.min(image.height - 1, y0 + 1), fy = sy - y0;
      for (let x = 0; x < width; x++) {
        const sx = columns[x]!, x0 = Math.floor(sx), x1 = Math.min(image.width - 1, x0 + 1), fx = sx - x0;
        const a = (y0 * image.width + x0) * 4, b = (y0 * image.width + x1) * 4;
        const c = (y1 * image.width + x0) * 4, d = (y1 * image.width + x1) * 4;
        const component = (channel: number): number =>
          (image.data[a + channel]! * (1 - fx) + image.data[b + channel]! * fx) * (1 - fy)
          + (image.data[c + channel]! * (1 - fx) + image.data[d + channel]! * fx) * fy;
        colors.setColor(y * width + x, { r: component(0), g: component(1), b: component(2), a: component(3) });
      }
    }
    return colors;
  }
  for (let y = 0; y < height; y += 1) {
    const startY = Math.floor((y * image.height) / height);
    const endY = Math.max(startY + 1, Math.floor(((y + 1) * image.height) / height));
    for (let x = 0; x < width; x += 1) {
      const startX = Math.floor((x * image.width) / width);
      const endX = Math.max(startX + 1, Math.floor(((x + 1) * image.width) / width));
      colors.setColor(y * width + x, averageRegion(image, startX, startY, endX, endY));
    }
  }
  return colors;
}

export function sampleGridFeatureColors(
  image: ImageData,
  width: number,
  height: number,
  baseColors?: RgbSource
): RgbBuffer {
  
  if (width >= image.width && height >= image.height) return sampleGridColors(image, width, height);
  const colors = new PackedRgbBuffer(width * height);
  for (let y = 0; y < height; y += 1) {
    const startY = Math.floor((y * image.height) / height);
    const endY = Math.max(startY + 1, Math.floor(((y + 1) * image.height) / height));
    for (let x = 0; x < width; x += 1) {
      const startX = Math.floor((x * image.width) / width);
      const endX = Math.max(startX + 1, Math.floor(((x + 1) * image.width) / width));
      const average = averageRegion(image, startX, startY, endX, endY);
      let feature: Rgb | null = null;
      let featureDistance = FEATURE_CONTRAST_THRESHOLD_SQUARED;
      for (let sourceY = startY; sourceY < endY; sourceY += 1) {
        for (let sourceX = startX; sourceX < endX; sourceX += 1) {
          const candidate = readPixel(image.data, image.width, sourceX, sourceY);
          if (candidate.a < average.a * 0.75) continue;
          const distance = colorDistance(candidate, average);
          if (distance <= featureDistance) continue;
          feature = candidate;
          featureDistance = distance;
        }
      }
      const index = y * width + x;
      colors.setColor(index, feature ?? (baseColors ? colorAt(baseColors, index) : average));
    }
  }
  return colors;
}

function colorDistance(left: Rgb, right: Rgb): number {
  const dr = left.r - right.r;
  const dg = left.g - right.g;
  const db = left.b - right.b;
  return dr * dr + dg * dg + db * db;
}

function nearestCentroid(color: Rgb, centroids: Rgb[]): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < centroids.length; index += 1) {
    const distance = colorDistance(color, centroids[index]!);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

function trainingSample(colors: RgbSource, include: (color: Rgb) => boolean): { sample: Rgb[]; count: number } {
  let count = 0;
  for (let index = 0; index < colors.length; index += 1) {
    if (include(colorAt(colors, index))) count += 1;
  }
  const sampleLength = Math.min(MAX_TRAINING_COLORS, count);
  const sample: Rgb[] = [];
  let includedIndex = 0;
  for (let index = 0; index < colors.length && sample.length < sampleLength; index += 1) {
    const color = colorAt(colors, index);
    if (!include(color)) continue;
    const targetIncludedIndex = Math.floor(sample.length * count / Math.max(1, sampleLength));
    if (includedIndex >= targetIncludedIndex) sample.push(color);
    includedIndex += 1;
  }
  return { sample, count };
}

export function cloneColorSource(colors: RgbSource): RgbSource {
  return Array.isArray(colors) ? [...colors] : (colors as RgbBuffer).slice();
}

export function clusterColors(
  colors: RgbSource,
  requestedCount: number,
  include: (color: Rgb) => boolean = () => true
): { assignments: Int16Array; centroids: Rgb[] } {
  const trainingResult = trainingSample(colors, include);
  if (trainingResult.count === 0) return { assignments: new Int16Array(), centroids: [] };
  const training = trainingResult.sample;
  const count = Math.max(1, Math.min(Math.round(requestedCount), trainingResult.count, 64));
  const centroids: Rgb[] = [{ ...training[0]! }];
  const nearestDistances = new Float64Array(training.length);
  nearestDistances.fill(Number.POSITIVE_INFINITY);
  while (centroids.length < count) {
    const latest = centroids.at(-1)!;
    let farthestIndex = 0;
    let farthestDistance = -1;
    for (let index = 0; index < training.length; index += 1) {
      nearestDistances[index] = Math.min(nearestDistances[index]!, colorDistance(training[index]!, latest));
      if (nearestDistances[index]! > farthestDistance) {
        farthestDistance = nearestDistances[index]!;
        farthestIndex = index;
      }
    }
    centroids.push({ ...training[farthestIndex]! });
  }

  for (let iteration = 0; iteration < 8; iteration += 1) {
    const sums = Array.from({ length: count }, () => ({ r: 0, g: 0, b: 0, a: 0, count: 0 }));
    for (const color of training) {
      const sum = sums[nearestCentroid(color, centroids)]!;
      sum.r += color.r;
      sum.g += color.g;
      sum.b += color.b;
      sum.a += color.a;
      sum.count += 1;
    }
    for (let index = 0; index < centroids.length; index += 1) {
      const sum = sums[index]!;
      if (sum.count === 0) continue;
      centroids[index] = {
        r: sum.r / sum.count,
        g: sum.g / sum.count,
        b: sum.b / sum.count,
        a: sum.a / sum.count
      };
    }
  }

  const assignments = new Int16Array(trainingResult.count);
  const nearestByColor = new Map<number, number>();
  let assignmentIndex = 0;
  for (let index = 0; index < colors.length; index += 1) {
    const color = colorAt(colors, index);
    if (!include(color)) continue;
    const key = packColorComponent(color.r) * 4294967296
      + packColorComponent(color.g) * 65536 + packColorComponent(color.b);
    let nearest = nearestByColor.get(key);
    if (nearest === undefined) {
      nearest = nearestCentroid(color, centroids);
      if (nearestByColor.size < 65536) nearestByColor.set(key, nearest);
    }
    assignments[assignmentIndex++] = nearest;
  }
  return { assignments, centroids };
}

export function colorKey(color: Rgb): number {
  return (Math.round(color.r) << 16) | (Math.round(color.g) << 8) | Math.round(color.b);
}

export function rgbToHex(color: Rgb): string {
  const component = (value: number): string => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
  return `#${component(color.r)}${component(color.g)}${component(color.b)}`;
}
