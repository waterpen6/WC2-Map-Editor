import { nativeVisualTransform, type MapDocument, type Rect } from "@wc2/domain";
import { annotationBounds, drawMapAnnotation, drawMapLabel, mapLabelBounds } from "@wc2/render-primitives";
import { colorDistance, type NativeArtworkStyle, type Rgb } from "./native-artwork-style";

export function addNativeBoundaryRepairWeights(weights: Float32Array, width: number, height: number,
  rect: Rect, scale: number, grid: number, boundaries: ReadonlyMap<number, Path2D>): void {
  if (!boundaries.size) return;
  const canvas = new OffscreenCanvas(width, height);
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.fillStyle = 'black'; context.fillRect(0, 0, width, height);
    context.setTransform(scale, 0, 0, scale, -rect.x * scale, -rect.y * scale);
    context.globalCompositeOperation = 'lighten'; context.lineCap = 'round'; context.lineJoin = 'round';
    const steps = Math.max(1, Math.min(32, Math.ceil(grid * scale * 2)));
    for (const [radius, path] of boundaries) for (let step = 1; step <= steps; step++) {
      const value = Math.round(step / steps * 255);
      context.strokeStyle = `rgb(${value},${value},${value})`;
      context.lineWidth = (radius - grid * step / steps) * 2;
      context.stroke(path);
    }
    const pixels = context.getImageData(0, 0, width, height).data;
    for (let i = 0; i < weights.length; i++) weights[i] = Math.max(weights[i]!, pixels[i * 4]! / 255);
  } finally { canvas.width = canvas.height = 0; }
}

export async function nativeArtworkObjectMask(map: MapDocument, rect: Rect, scale: number, width: number, height: number,
  include?: { labels: ReadonlySet<string>; annotations: ReadonlySet<string> }): Promise<Uint8Array> {
  const source = map.nativeVisuals!;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const { scaleX: sx, scaleY: sy, offsetX: ox, offsetY: oy } = nativeVisualTransform(map);
  const visible = (bounds: Rect): boolean => bounds.x * sx + ox < rect.x + rect.width && (bounds.x + bounds.width) * sx + ox > rect.x
    && bounds.y * sy + oy < rect.y + rect.height && (bounds.y + bounds.height) * sy + oy > rect.y;
  try {
    ctx.scale(scale, scale); ctx.translate(ox - rect.x, oy - rect.y); ctx.scale(sx, sy);
    for (const label of source.bakedLabels) if ((!include || include.labels.has(label.id)) && visible(mapLabelBounds(label))) drawMapLabel(ctx, label);
    for (const annotation of source.bakedAnnotations) {
      if (include && !include.annotations.has(annotation.id)) continue;
      if (!annotation.visible || !visible(annotationBounds(annotation))) continue;
      const asset = map.annotationAssets.find(asset => asset.id === annotation.assetId);
      if (!asset) {
        if (map.annotations.some(item => item.id === annotation.id && item.assetId === annotation.assetId)) {
          throw new Error(`Missing baked annotation asset ${annotation.assetId}`);
        }
        
        
        
        const bounds = annotationBounds(annotation);
        ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
        continue;
      }
      const bitmap = await createImageBitmap(asset.blob ?? await (await fetch(asset.dataUrl)).blob());
      try { drawMapAnnotation(ctx, annotation, bitmap); } finally { bitmap.close(); }
    }
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const mask = new Uint8Array(width * height);
    
    const radius = Math.ceil(scale);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (!pixels[(y * width + x) * 4 + 3]) continue;
      for (let dy = -radius; dy <= radius; dy++) {
        if (y + dy < 0 || y + dy >= height) continue;
        mask.fill(1, (y + dy) * width + Math.max(0, x - radius), (y + dy) * width + Math.min(width, x + radius + 1));
      }
    }
    return mask;
  } finally { canvas.width = canvas.height = 0; }
}


export function nativeArtworkLocalMaterial(pixels: ImageData, protectedPixels: Uint8Array, rect: Rect, scale: number,
  profile: NativeArtworkStyle, kindAt: (x: number, y: number) => "land" | "sea" | undefined,
  ownerAt: (x: number, y: number) => number): (kind: "land" | "sea", x: number, y: number, owner?: number) => Rgb {
  const step = 32, radius = 64;
  const samples: Record<"land" | "sea", Map<string, Rgb>> = { land: new Map(), sea: new Map() };
  const areaSamples = new Map<number, Map<string, Rgb>>();
  const areaColors = new Map<number, Rgb>();
  const median = (values: Rgb[]): Rgb => [0, 1, 2].map(c =>
    values.map(value => value[c]!).sort((a, b) => a - b)[Math.floor(values.length / 2)]!) as unknown as Rgb;
  const x0 = Math.ceil(rect.x / step), x1 = Math.floor((rect.x + rect.width) / step);
  const y0 = Math.ceil(rect.y / step), y1 = Math.floor((rect.y + rect.height) / step);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const values: Record<"land" | "sea", Rgb[]> = { land: [], sea: [] };
    const byOwner = new Map<number, Rgb[]>();
    for (let dy = -12; dy <= 12; dy += 4) for (let dx = -12; dx <= 12; dx += 4) {
      const wx = x * step + dx, wy = y * step + dy, kind = kindAt(wx, wy);
      if (!kind || kindAt(wx - 12, wy) !== kind || kindAt(wx + 12, wy) !== kind
        || kindAt(wx, wy - 12) !== kind || kindAt(wx, wy + 12) !== kind) continue;
      const px = Math.floor((wx - rect.x) * scale), py = Math.floor((wy - rect.y) * scale);
      if (px < 0 || py < 0 || px >= pixels.width || py >= pixels.height || protectedPixels[py * pixels.width + px]) continue;
      const p = (py * pixels.width + px) * 4;
      const color: Rgb = [pixels.data[p]!, pixels.data[p + 1]!, pixels.data[p + 2]!];
      if (pixels.data[p + 3] && colorDistance(color, profile[kind].color) < 55) values[kind].push(color);
      const owner = ownerAt(wx, wy);
      if (owner < 0 || !pixels.data[p + 3] || colorDistance(color, profile.coast) < 24
        || colorDistance(color, kind === 'land' ? profile.border : profile.seaBorder) < 10
        || [[-8, 0], [8, 0], [0, -8], [0, 8]].some(([dx, dy]) => ownerAt(wx + dx!, wy + dy!) !== owner)) continue;
      const owned = byOwner.get(owner) ?? [];
      owned.push(color); byOwner.set(owner, owned);
    }
    for (const kind of ["land", "sea"] as const) if (values[kind].length >= 4) {
      samples[kind].set(`${x}:${y}`, median(values[kind]));
    }
    for (const [owner, colors] of byOwner) if (colors.length >= 3) {
      const owned = areaSamples.get(owner) ?? new Map<string, Rgb>();
      owned.set(`${x}:${y}`, median(colors)); areaSamples.set(owner, owned);
    }
  }
  for (const [owner, colors] of areaSamples) areaColors.set(owner, median([...colors.values()]));
  const nodes = new Map<number | "land" | "sea", Map<number, Rgb>>();
  const node = (kind: "land" | "sea", x: number, y: number, owner?: number): Rgb => {
    const group = owner ?? kind;
    let cache = nodes.get(group);
    if (!cache) { cache = new Map(); nodes.set(group, cache); }
    const key = (y - y0 + 2) * (x1 - x0 + 5) + x - x0 + 2, cached = cache.get(key);
    if (cached) return cached;
    const field = owner === undefined ? samples[kind] : areaSamples.get(owner);
    let weight = 0; const sum = [0, 0, 0];
    for (let dy = -radius / step; dy <= radius / step; dy++) for (let dx = -radius / step; dx <= radius / step; dx++) {
      const color = field?.get(`${x + dx}:${y + dy}`);
      if (!color) continue;
      const w = 1 / (1 + dx * dx + dy * dy); weight += w;
      for (let c = 0; c < 3; c++) sum[c]! += color[c]! * w;
    }
    const color = (weight ? sum.map(v => v / weight) : owner === undefined ? profile[kind].color
      : areaColors.get(owner) ?? profile[kind].color) as Rgb;
    cache.set(key, color); return color;
  };
  return (kind, x, y, owner) => {
    const ix = Math.floor(x / step), iy = Math.floor(y / step), fx = x / step - ix, fy = y / step - iy;
    const a = node(kind, ix, iy, owner), b = node(kind, ix + 1, iy, owner), c = node(kind, ix, iy + 1, owner), d = node(kind, ix + 1, iy + 1, owner);
    return [0, 1, 2].map(i => (a[i]! * (1 - fx) + b[i]! * fx) * (1 - fy) + (c[i]! * (1 - fx) + d[i]! * fx) * fy) as unknown as Rgb;
  };
}
