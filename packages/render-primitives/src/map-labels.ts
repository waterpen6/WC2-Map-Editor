import type { MapLabel, Point, Rect } from "@wc2/domain";

const DEGREE = Math.PI / 180;

export function drawMapLabel(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  label: MapLabel,
  position: Point = label.position
): void {
  if (!label.visible || !label.text) return;
  context.save();
  context.translate(position.x, position.y);
  context.rotate(label.rotation * DEGREE);
  context.transform(1, Math.tan(label.skewY * DEGREE), Math.tan(label.skewX * DEGREE), 1, 0, 0);
  context.scale(label.scaleX, label.scaleY);
  context.globalAlpha *= Math.max(0, Math.min(1, finiteOr(label.opacity, 1)));
  context.textBaseline = "middle";
  context.font = `600 ${label.fontSize}px ${label.fontFamily}`;
  context.lineJoin = "round";
  context.strokeStyle = label.strokeColor;
  context.fillStyle = label.color;
  context.lineWidth = label.strokeWidth * 2;
  if (Math.abs(label.bend) < 0.001 || Array.from(label.text).length < 2) drawStraightLabel(context, label);
  else drawBentLabel(context, label);
  context.restore();
}

export function mapLabelContainsPoint(label: MapLabel, point: Point): boolean {
  return containsPoint(mapLabelBounds(label), point);
}

export function mapLabelBounds(label: MapLabel): Rect {
  const estimatedWidth = Math.max(label.fontSize, Array.from(label.text).length * label.fontSize * 0.82);
  const padding = label.strokeWidth * 2 + 2;
  const left = label.align === "left"
    ? -padding
    : label.align === "right"
      ? -estimatedWidth - padding
      : -estimatedWidth / 2 - padding;
  const right = label.align === "left"
    ? estimatedWidth + padding
    : label.align === "right"
      ? padding
      : estimatedWidth / 2 + padding;
  const halfHeight = label.fontSize * 0.7 + padding;
  const bendOffset = label.bend * label.fontSize * 1.5;
  const bendPadding = Math.abs(label.bend) * label.fontSize * 0.35;
  const top = -halfHeight - Math.max(0, bendOffset) - bendPadding;
  const bottom = halfHeight + Math.max(0, -bendOffset) + bendPadding;
  const corners = [
    transformedLabelPoint(label, left, top),
    transformedLabelPoint(label, right, top),
    transformedLabelPoint(label, right, bottom),
    transformedLabelPoint(label, left, bottom)
  ];
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function transformedLabelPoint(label: MapLabel, x: number, y: number): Point {
  const scaledX = x * finiteOr(label.scaleX, 1);
  const scaledY = y * finiteOr(label.scaleY, 1);
  const skewedX = scaledX + Math.tan(finiteOr(label.skewX, 0) * DEGREE) * scaledY;
  const skewedY = Math.tan(finiteOr(label.skewY, 0) * DEGREE) * scaledX + scaledY;
  const rotation = finiteOr(label.rotation, 0) * DEGREE;
  const cosine = Math.cos(rotation);
  const sine = Math.sin(rotation);
  return {
    x: label.position.x + cosine * skewedX - sine * skewedY,
    y: label.position.y + sine * skewedX + cosine * skewedY
  };
}

function drawStraightLabel(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, label: MapLabel): void {
  context.textAlign = label.align;
  paintText(context, label.text, 0, 0, label.strokeWidth);
}

function drawBentLabel(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, label: MapLabel): void {
  const glyphs = Array.from(label.text).map((text) => ({ text, width: context.measureText(text).width }));
  const totalWidth = glyphs.reduce((sum, glyph) => sum + glyph.width, 0);
  if (totalWidth <= 0) return;
  const start = label.align === "left" ? 0 : label.align === "right" ? -totalWidth : -totalWidth / 2;
  const halfWidth = Math.max(1, totalWidth / 2);
  const height = label.bend * label.fontSize * 1.5;
  let cursor = start;
  context.textAlign = "center";
  for (const glyph of glyphs) {
    const x = cursor + glyph.width / 2;
    const normalized = Math.max(-1, Math.min(1, (x - start - halfWidth) / halfWidth));
    const y = -height * (1 - normalized * normalized);
    const slope = (2 * height * normalized) / halfWidth;
    context.save();
    context.translate(x, y);
    context.rotate(Math.atan(slope));
    paintText(context, glyph.text, 0, 0, label.strokeWidth);
    context.restore();
    cursor += glyph.width;
  }
}

function paintText(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  strokeWidth: number
): void {
  if (strokeWidth > 0) context.strokeText(text, x, y);
  context.fillText(text, x, y);
}

function containsPoint(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
