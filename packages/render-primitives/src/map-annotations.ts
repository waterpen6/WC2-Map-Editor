import type { MapAnnotation, Point, Rect } from "@wc2/domain";

const DEGREE = Math.PI / 180;

export function drawMapAnnotation(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  annotation: MapAnnotation,
  image: CanvasImageSource | null
): void {
  if (!annotation.visible || !image) return;
  const size = annotationDrawSize(annotation);
  const scaleX = finiteOr(annotation.scaleX, 1);
  const scaleY = finiteOr(annotation.scaleY, 1);
  const skewX = finiteOr(annotation.skewX, 0);
  const skewY = finiteOr(annotation.skewY, 0);
  const bend = finiteOr(annotation.bend, 0);
  context.save();
  context.translate(annotation.position.x, annotation.position.y);
  context.rotate(annotation.rotation * DEGREE);
  context.transform(1, Math.tan(skewY * DEGREE), Math.tan(skewX * DEGREE), 1, 0, 0);
  context.scale(scaleX, scaleY);
  context.globalAlpha *= Math.max(0, Math.min(1, annotation.opacity));
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  if (Math.abs(bend) < 0.001) context.drawImage(image, -size / 2, -size / 2, size, size);
  else drawBentAnnotation(context, image, size, bend);
  context.restore();
}

export function annotationBounds(annotation: MapAnnotation): Rect {
  const size = annotationDrawSize(annotation);
  const scaleX = finiteOr(annotation.scaleX, 1);
  const scaleY = finiteOr(annotation.scaleY, 1);
  const skewX = finiteOr(annotation.skewX, 0);
  const skewY = finiteOr(annotation.skewY, 0);
  const bend = finiteOr(annotation.bend, 0);
  const baseWidth = size * Math.abs(scaleX);
  const baseHeight = size * Math.abs(scaleY);
  const skewWidth = baseWidth + baseHeight * Math.abs(Math.tan(skewX * DEGREE));
  const skewHeight = baseHeight + baseWidth * Math.abs(Math.tan(skewY * DEGREE));
  const bendHeight = Math.abs(bend) * size * 0.9 * Math.abs(scaleY);
  const rotation = annotation.rotation * DEGREE;
  const width = Math.abs(Math.cos(rotation)) * skewWidth + Math.abs(Math.sin(rotation)) * (skewHeight + bendHeight);
  const height = Math.abs(Math.sin(rotation)) * skewWidth + Math.abs(Math.cos(rotation)) * (skewHeight + bendHeight);
  return {
    x: annotation.position.x - width / 2,
    y: annotation.position.y - height / 2,
    width,
    height
  };
}

export function annotationContainsPoint(annotation: MapAnnotation, point: Point): boolean {
  const bounds = annotationBounds(annotation);
  return point.x >= bounds.x && point.x <= bounds.x + bounds.width && point.y >= bounds.y && point.y <= bounds.y + bounds.height;
}

function drawBentAnnotation(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  image: CanvasImageSource,
  size: number,
  bend: number
): void {
  const source = imageDimensions(image);
  if (source.width <= 0 || source.height <= 0) return;
  const slices = Math.max(12, Math.min(48, Math.round(size / 3)));
  const sourceWidth = source.width / slices;
  const targetWidth = size / slices;
  const halfWidth = size / 2;
  const height = bend * size * 0.45;
  for (let index = 0; index < slices; index += 1) {
    const x = -halfWidth + (index + 0.5) * targetWidth;
    const normalized = x / Math.max(1, halfWidth);
    const y = -height * (1 - normalized * normalized);
    const slope = (2 * height * normalized) / Math.max(1, halfWidth);
    context.save();
    context.translate(x, y);
    context.rotate(Math.atan(slope));
    context.drawImage(
      image,
      index * sourceWidth,
      0,
      sourceWidth,
      source.height,
      -targetWidth * 0.56,
      -size / 2,
      targetWidth * 1.12,
      size
    );
    context.restore();
  }
}

function imageDimensions(source: CanvasImageSource): { width: number; height: number } {
  const value = source as unknown as {
    width?: number;
    height?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
  };
  return {
    width: numericDimension(value.naturalWidth, value.videoWidth, value.width),
    height: numericDimension(value.naturalHeight, value.videoHeight, value.height)
  };
}

function numericDimension(...values: Array<number | undefined>): number {
  return values.find((value): value is number => typeof value === "number" && Number.isFinite(value)) ?? 0;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function annotationDrawSize(annotation: MapAnnotation): number {
  return Math.max(8, annotation.size);
}
