const ANALYSIS_EDGE = 96;
const MAX_SYNTHESIS_EDGE = 768;

type Rgb = [number, number, number];

export interface TextureFeatures {
  baseColor: Rgb;
  shadowColor: Rgb;
  highlightColor: Rgb;
  luminanceContrast: number;
  roughness: number;
  coarseVariation: number;
  chromaVariation: number;
  featureScale: number;
  directionality: number;
  seed: number;
}

export interface TextureSynthesisOptions {
  wrapX: boolean;
  scale: number;
}

const featureCache = new WeakMap<object, TextureFeatures>();
const canvasCache = new WeakMap<object, Map<string, HTMLCanvasElement>>();

export function createFeatureTextureCanvas(
  source: CanvasImageSource,
  targetWidth: number,
  targetHeight: number,
  options: TextureSynthesisOptions
): HTMLCanvasElement | null {
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  const ratio = Math.min(1, MAX_SYNTHESIS_EDGE / Math.max(width, height));
  const synthesisWidth = Math.max(1, Math.round(width * ratio));
  const synthesisHeight = Math.max(1, Math.round(height * ratio));
  const normalizedScale = clamp(options.scale, 0.1, 8);
  const sourceKey = source as object;
  const cacheKey = `${synthesisWidth}x${synthesisHeight}:${options.wrapX ? 1 : 0}:${normalizedScale.toFixed(3)}`;
  const cached = canvasCache.get(sourceKey)?.get(cacheKey);
  if (cached) return cached;

  let features = featureCache.get(sourceKey);
  if (!features) {
    features = analyzeTextureSource(source) ?? undefined;
    if (!features) return null;
    featureCache.set(sourceKey, features);
  }

  const canvas = document.createElement("canvas");
  canvas.width = synthesisWidth;
  canvas.height = synthesisHeight;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(synthesisWidth, synthesisHeight);
  image.data.set(synthesizeTexturePixels(features, synthesisWidth, synthesisHeight, {
    wrapX: options.wrapX,
    scale: normalizedScale
  }));
  context.putImageData(image, 0, 0);

  const variants = canvasCache.get(sourceKey) ?? new Map<string, HTMLCanvasElement>();
  variants.set(cacheKey, canvas);
  canvasCache.set(sourceKey, variants);
  return canvas;
}

export function analyzeTexturePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number
): TextureFeatures {
  const pixelCount = Math.max(0, Math.floor(width) * Math.floor(height));
  if (pixelCount === 0 || data.length < pixelCount * 4) return emptyFeatures();

  const luminance = new Float32Array(pixelCount);
  const weights = new Float32Array(pixelCount);
  const sums: Rgb = [0, 0, 0];
  let totalWeight = 0;
  let luminanceSum = 0;
  let seed = 2166136261;

  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    const weight = (data[offset + 3] ?? 0) / 255;
    if (weight <= 0.01) continue;
    const red = data[offset] ?? 0;
    const green = data[offset + 1] ?? 0;
    const blue = data[offset + 2] ?? 0;
    const value = pixelLuminance(red, green, blue);
    weights[index] = weight;
    luminance[index] = value;
    sums[0] += red * weight;
    sums[1] += green * weight;
    sums[2] += blue * weight;
    luminanceSum += value * weight;
    totalWeight += weight;
    seed ^= red | (green << 8) | (blue << 16) | ((data[offset + 3] ?? 0) << 24);
    seed = Math.imul(seed, 16777619) >>> 0;
  }

  if (totalWeight <= 0) return emptyFeatures();
  const baseColor = sums.map((value) => value / totalWeight) as Rgb;
  const meanLuminance = luminanceSum / totalWeight;
  let luminanceVariance = 0;
  const channelVariance: Rgb = [0, 0, 0];
  for (let index = 0; index < pixelCount; index += 1) {
    const weight = weights[index] ?? 0;
    if (weight <= 0) continue;
    const offset = index * 4;
    luminanceVariance += ((luminance[index] ?? 0) - meanLuminance) ** 2 * weight;
    for (let channel = 0; channel < 3; channel += 1) {
      channelVariance[channel] = (channelVariance[channel] ?? 0) +
        ((data[offset + channel] ?? 0) - (baseColor[channel] ?? 0)) ** 2 * weight;
    }
  }
  const luminanceDeviation = Math.sqrt(luminanceVariance / totalWeight);
  const threshold = Math.max(2, luminanceDeviation * 0.2);
  const shadow = paletteGroup(data, luminance, weights, meanLuminance - threshold, "below");
  const highlight = paletteGroup(data, luminance, weights, meanLuminance + threshold, "above");
  const horizontalDifference = neighborDifference(luminance, weights, width, height, 1, 0);
  const verticalDifference = neighborDifference(luminance, weights, width, height, 0, 1);
  const fineDifference = (horizontalDifference + verticalDifference) / 2;
  const mediumDifference = (
    neighborDifference(luminance, weights, width, height, 4, 0) +
    neighborDifference(luminance, weights, width, height, 0, 4)
  ) / 2;
  const broadDifference = (
    neighborDifference(luminance, weights, width, height, 12, 0) +
    neighborDifference(luminance, weights, width, height, 0, 12)
  ) / 2;
  const channelDeviation = channelVariance.reduce((sum, value) => sum + Math.sqrt(value / totalWeight), 0) / 3;
  const directionDenominator = horizontalDifference + verticalDifference;
  const mediumGrowth = Math.max(0, mediumDifference - fineDifference * 0.72) / Math.max(1, mediumDifference);
  const broadGrowth = Math.max(0, broadDifference - mediumDifference * 0.72) / Math.max(1, broadDifference);

  return {
    baseColor,
    shadowColor: blendColor(baseColor, shadow ?? baseColor, 0.86),
    highlightColor: blendColor(baseColor, highlight ?? baseColor, 0.86),
    luminanceContrast: clamp(luminanceDeviation / 88, 0, 1),
    roughness: clamp(fineDifference / 56, 0, 1),
    coarseVariation: clamp(broadDifference / 72, 0, 1),
    chromaVariation: clamp(Math.max(0, channelDeviation - luminanceDeviation * 0.58) / 72, 0, 1),
    featureScale: clamp(mediumGrowth * 0.58 + broadGrowth * 0.42, 0, 1),
    directionality: directionDenominator <= 1e-6
      ? 0
      : clamp((verticalDifference - horizontalDifference) / directionDenominator, -1, 1),
    seed: seed || 1
  };
}

export function synthesizeTexturePixels(
  features: TextureFeatures,
  width: number,
  height: number,
  options: TextureSynthesisOptions
): Uint8ClampedArray {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const output = new Uint8ClampedArray(safeWidth * safeHeight * 4);
  const minimumEdge = Math.max(8, Math.min(safeWidth, safeHeight));
  const detailScale = clamp(options.scale, 0.1, 8);
  const coarseCell = Math.max(6, minimumEdge * (0.12 + features.featureScale * 0.18) * detailScale);
  const mediumCell = Math.max(2.5, coarseCell * (0.2 + features.featureScale * 0.08));
  const fineCell = Math.max(1.25, (1.8 + features.featureScale * 4.5) * detailScale);
  const broadWeight = 0.5 + features.coarseVariation * 0.28;
  const mediumWeight = 0.3 + features.luminanceContrast * 0.16;
  const fineWeight = 0.12 + features.roughness * 0.38;
  const weightTotal = broadWeight + mediumWeight + fineWeight;
  const fiberStrength = Math.max(0, Math.abs(features.directionality) - 0.08) * 0.11;
  const grainStrength = features.roughness * 10;
  const chromaStrength = features.chromaVariation * 13;

  for (let y = 0; y < safeHeight; y += 1) {
    for (let x = 0; x < safeWidth; x += 1) {
      const sampleX = options.wrapX && safeWidth > 1 && x === safeWidth - 1 ? 0 : x;
      const broad = valueNoise(sampleX, y, coarseCell, features.seed + 17, safeWidth, options.wrapX);
      const medium = valueNoise(sampleX, y, mediumCell, features.seed + 43, safeWidth, options.wrapX);
      const fine = valueNoise(sampleX, y, fineCell, features.seed + 79, safeWidth, options.wrapX);
      const field = (broad * broadWeight + medium * mediumWeight + fine * fineWeight) / weightTotal;
      const fiber = directionalFiber(
        sampleX,
        y,
        safeWidth,
        fineCell * 3.5,
        broad,
        features.directionality,
        options.wrapX
      );
      const toneRange = 0.2 + features.luminanceContrast * 0.32 + features.coarseVariation * 0.12;
      const tone = clamp(0.5 + field * toneRange + fiber * fiberStrength, 0, 1);
      const color = paletteColor(features, tone);
      const grain = (hashUnit(sampleX, y, features.seed + 131) * 2 - 1) * grainStrength;
      const redNoise = valueNoise(sampleX, y, mediumCell * 0.75, features.seed + 193, safeWidth, options.wrapX);
      const blueNoise = valueNoise(sampleX, y, mediumCell * 0.9, features.seed + 229, safeWidth, options.wrapX);
      const offset = (y * safeWidth + x) * 4;
      output[offset] = byte(color[0] + grain + redNoise * chromaStrength);
      output[offset + 1] = byte(color[1] + grain * 0.72 - (redNoise + blueNoise) * chromaStrength * 0.24);
      output[offset + 2] = byte(color[2] + grain + blueNoise * chromaStrength);
      output[offset + 3] = 255;
    }
  }
  return output;
}

function analyzeTextureSource(source: CanvasImageSource): TextureFeatures | null {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = ANALYSIS_EDGE;
    canvas.height = ANALYSIS_EDGE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.clearRect(0, 0, ANALYSIS_EDGE, ANALYSIS_EDGE);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, ANALYSIS_EDGE, ANALYSIS_EDGE);
    return analyzeTexturePixels(context.getImageData(0, 0, ANALYSIS_EDGE, ANALYSIS_EDGE).data, ANALYSIS_EDGE, ANALYSIS_EDGE);
  } catch {
    return null;
  }
}

function paletteGroup(
  data: Uint8ClampedArray,
  luminance: Float32Array,
  weights: Float32Array,
  threshold: number,
  mode: "below" | "above"
): Rgb | null {
  const sums: Rgb = [0, 0, 0];
  let totalWeight = 0;
  for (let index = 0; index < luminance.length; index += 1) {
    const matches = mode === "below"
      ? (luminance[index] ?? 0) <= threshold
      : (luminance[index] ?? 0) >= threshold;
    const weight = weights[index] ?? 0;
    if (!matches || weight <= 0) continue;
    const offset = index * 4;
    sums[0] += (data[offset] ?? 0) * weight;
    sums[1] += (data[offset + 1] ?? 0) * weight;
    sums[2] += (data[offset + 2] ?? 0) * weight;
    totalWeight += weight;
  }
  return totalWeight > 0 ? sums.map((value) => value / totalWeight) as Rgb : null;
}

function neighborDifference(
  luminance: Float32Array,
  weights: Float32Array,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number
): number {
  let total = 0;
  let totalWeight = 0;
  for (let y = 0; y + offsetY < height; y += 1) {
    for (let x = 0; x + offsetX < width; x += 1) {
      const left = y * width + x;
      const right = (y + offsetY) * width + x + offsetX;
      const weight = Math.min(weights[left] ?? 0, weights[right] ?? 0);
      if (weight <= 0) continue;
      total += Math.abs((luminance[left] ?? 0) - (luminance[right] ?? 0)) * weight;
      totalWeight += weight;
    }
  }
  return totalWeight > 0 ? total / totalWeight : 0;
}

function valueNoise(
  x: number,
  y: number,
  cellSize: number,
  seed: number,
  width: number,
  wrapX: boolean
): number {
  const periodicCells = wrapX && width > 1 ? Math.max(2, Math.round((width - 1) / cellSize)) : 0;
  const sourceX = periodicCells > 0 ? x / (width - 1) * periodicCells : x / cellSize;
  const sourceY = y / cellSize;
  const rawX = Math.floor(sourceX);
  const y0 = Math.floor(sourceY);
  const x0 = periodicCells > 0 ? modulo(rawX, periodicCells) : rawX;
  const x1 = periodicCells > 0 ? (x0 + 1) % periodicCells : x0 + 1;
  const tx = fade(sourceX - Math.floor(sourceX));
  const ty = fade(sourceY - y0);
  const top = mix(hashUnit(x0, y0, seed), hashUnit(x1, y0, seed), tx);
  const bottom = mix(hashUnit(x0, y0 + 1, seed), hashUnit(x1, y0 + 1, seed), tx);
  return mix(top, bottom, ty) * 2 - 1;
}

function directionalFiber(
  x: number,
  y: number,
  width: number,
  cellSize: number,
  broadNoise: number,
  directionality: number,
  wrapX: boolean
): number {
  if (Math.abs(directionality) <= 0.08) return 0;
  if (directionality > 0) return Math.sin(Math.PI * 2 * (y / cellSize + broadNoise * 0.16));
  if (wrapX && width > 1) {
    const cycles = Math.max(1, Math.round((width - 1) / cellSize));
    return Math.sin(Math.PI * 2 * (x / (width - 1) * cycles + broadNoise * 0.16));
  }
  return Math.sin(Math.PI * 2 * (x / cellSize + broadNoise * 0.16));
}

function paletteColor(features: TextureFeatures, tone: number): Rgb {
  return tone <= 0.5
    ? blendColor(features.shadowColor, features.baseColor, tone * 2)
    : blendColor(features.baseColor, features.highlightColor, (tone - 0.5) * 2);
}

function blendColor(left: Rgb, right: Rgb, ratio: number): Rgb {
  return [
    mix(left[0], right[0], ratio),
    mix(left[1], right[1], ratio),
    mix(left[2], right[2], ratio)
  ];
}

function hashUnit(x: number, y: number, seed: number): number {
  let value = Math.imul(Math.trunc(x) + Math.imul(seed, 1013), 374761393);
  value ^= Math.imul(Math.trunc(y) + Math.imul(seed, 1619), 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 0xffffffff;
}

function pixelLuminance(red: number, green: number, blue: number): number {
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function emptyFeatures(): TextureFeatures {
  return {
    baseColor: [128, 128, 128],
    shadowColor: [128, 128, 128],
    highlightColor: [128, 128, 128],
    luminanceContrast: 0,
    roughness: 0,
    coarseVariation: 0,
    chromaVariation: 0,
    featureScale: 0,
    directionality: 0,
    seed: 1
  };
}

function fade(value: number): number {
  return value * value * (3 - 2 * value);
}

function mix(left: number, right: number, ratio: number): number {
  return left + (right - left) * ratio;
}

function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function byte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}
