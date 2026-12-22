export interface SourceTexturePatternOptions {
  scale: number;
  worldWidth: number;
  worldHeight?: number;
  stretch?: boolean;
  wrapX: boolean;
  tint: string;
  tintStrength: number;
  bounds?: { x: number; y: number; width: number; height: number };
}

const tintedSources = new WeakMap<object, Map<string, HTMLCanvasElement>>();

 
export function softLightTextureChannel(base: number, texture: number): number {
  const b = Math.max(0, Math.min(1, base / 255)), s = Math.max(0, Math.min(1, texture / 255));
  const detail = b <= .25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return 255 * (s <= .5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (detail - b));
}

export function sourceTextureScaleX(width: number, worldWidth: number, scale: number, wrapX: boolean): number {
  return wrapX ? worldWidth / (Math.max(1, Math.round(worldWidth / (width * scale))) * width) : scale;
}

 
export function createSourceTexturePattern(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  options: SourceTexturePatternOptions
): CanvasPattern {
  const dimensions = source as { width: number; height: number; naturalWidth?: number; naturalHeight?: number };
  const width = dimensions.naturalWidth ?? dimensions.width;
  const height = dimensions.naturalHeight ?? dimensions.height;
  if (!(width > 0 && height > 0)) throw new Error("Texture image has no decoded pixels");
  let tile = source;
  if (options.tintStrength > 0) {
    const key = `${options.tint}:${options.tintStrength}`;
    const variants = tintedSources.get(source) ?? new Map<string, HTMLCanvasElement>();
    let canvas = variants.get(key);
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const tileContext = canvas.getContext("2d");
      if (!tileContext) throw new Error("Cannot allocate texture tint surface");
      tileContext.drawImage(source, 0, 0);
      tileContext.globalCompositeOperation = "source-atop";
      tileContext.globalAlpha = options.tintStrength;
      tileContext.fillStyle = options.tint;
      tileContext.fillRect(0, 0, width, height);
      variants.set(key, canvas);
      while (variants.size > 2) variants.delete(variants.keys().next().value!);
      tintedSources.set(source, variants);
    }
    tile = canvas;
  }
  const pattern = context.createPattern(tile, options.stretch ? "no-repeat" : "repeat");
  if (!pattern) throw new Error("Cannot create source texture pattern");
  const scale = Math.max(0.1, options.scale);
  
  const worldWidth = options.bounds?.width ?? options.worldWidth;
  const worldHeight = options.bounds?.height ?? options.worldHeight!;
  const scaleX = options.stretch ? worldWidth / width : sourceTextureScaleX(width, worldWidth, scale, options.wrapX);
  const scaleY = options.stretch ? worldHeight / height : scale;
  pattern.setTransform(new DOMMatrix().translate(options.bounds?.x ?? 0, options.bounds?.y ?? 0).scale(scaleX, scaleY));
  return pattern;
}
