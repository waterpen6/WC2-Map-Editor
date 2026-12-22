import type {
  BoundaryPlacement,
  PaintBrushMode,
  PaintFalloff,
  PaintIconRotationMode,
  PaintIconTintMode,
  PaintStroke,
  Point,
  Rect
} from "./types";

export interface PaintStrokeSettings {
  mode: PaintBrushMode;
  boundaryPlacement: BoundaryPlacement;
  size: number;
  color: string;
  opacity: number;
  hardness: number;
  spacing: number;
  density: number;
  scatter: number;
  falloff: PaintFalloff;
  flow: number;
  intensity: number;
  iconAssetId: string | null;
  iconRotation: number;
  iconRotationMode: PaintIconRotationMode;
  iconSizeJitter: number;
  iconAngleJitter: number;
  iconTintMode: PaintIconTintMode;
  seed: number;
}

export const DEFAULT_PAINT_STROKE_SETTINGS: PaintStrokeSettings = {
  mode: "normal",
  boundaryPlacement: "above",
  size: 32,
  color: "#6d978d",
  opacity: 1,
  hardness: 0.8,
  spacing: 0.15,
  density: 0.65,
  scatter: 0,
  falloff: "soft",
  flow: 0.2,
  intensity: 0.5,
  iconAssetId: null,
  iconRotation: 0,
  iconRotationMode: "fixed",
  iconSizeJitter: 0,
  iconAngleJitter: 0,
  iconTintMode: "none",
  seed: 1
};

export function createPaintStroke(
  id: string,
  points: readonly Point[],
  settings: PaintStrokeSettings
): PaintStroke | null {
  const normalizedPoints = points
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    .map((point) => ({ x: point.x, y: point.y }));
  if (normalizedPoints.length === 0) return null;
  const normalized = normalizePaintStrokeSettings(settings);
  return {
    id,
    ...normalized,
    points: normalizedPoints,
    bounds: paintStrokeBounds(
      normalizedPoints,
      normalized.size,
      normalized.scatter,
      normalized.mode === "icon" ? normalized.iconSizeJitter : 0
    )
  };
}

export function normalizePaintStrokeSettings(
  settings: Partial<PaintStrokeSettings>
): PaintStrokeSettings {
  const defaults = DEFAULT_PAINT_STROKE_SETTINGS;
  return {
    mode: isPaintBrushMode(settings.mode) ? settings.mode : defaults.mode,
    boundaryPlacement: isBoundaryPlacement(settings.boundaryPlacement)
      ? settings.boundaryPlacement
      : defaults.boundaryPlacement,
    size: bounded(settings.size, defaults.size, 1, 1024),
    color: typeof settings.color === "string" && /^#[0-9a-f]{6}$/i.test(settings.color)
      ? settings.color.toLowerCase()
      : defaults.color,
    opacity: bounded(settings.opacity, defaults.opacity, 0, 1),
    hardness: bounded(settings.hardness, defaults.hardness, 0, 1),
    spacing: bounded(settings.spacing, defaults.spacing, 0.01, 2.5),
    density: bounded(settings.density, defaults.density, 0.01, 1),
    scatter: bounded(settings.scatter, defaults.scatter, 0, 2),
    falloff: isPaintFalloff(settings.falloff) ? settings.falloff : defaults.falloff,
    flow: bounded(settings.flow, defaults.flow, 0.01, 1),
    intensity: bounded(settings.intensity, defaults.intensity, 0.01, 1),
    iconAssetId: typeof settings.iconAssetId === "string" && settings.iconAssetId.trim()
      ? settings.iconAssetId.trim().slice(0, 100)
      : defaults.iconAssetId,
    iconRotation: bounded(settings.iconRotation, defaults.iconRotation, -180, 180),
    iconRotationMode: isPaintIconRotationMode(settings.iconRotationMode)
      ? settings.iconRotationMode
      : defaults.iconRotationMode,
    iconSizeJitter: bounded(settings.iconSizeJitter, defaults.iconSizeJitter, 0, 1),
    iconAngleJitter: bounded(settings.iconAngleJitter, defaults.iconAngleJitter, 0, 180),
    iconTintMode: isPaintIconTintMode(settings.iconTintMode)
      ? settings.iconTintMode
      : defaults.iconTintMode,
    seed: Number.isInteger(settings.seed)
      ? Math.max(0, Math.min(0x7fffffff, settings.seed!))
      : defaults.seed
  };
}

export function paintStrokeBounds(
  points: readonly Point[],
  size: number,
  scatter = 0,
  sizeJitter = 0
): Rect {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = points[0]!.x;
  let minY = points[0]!.y;
  let maxX = minX;
  let maxY = minY;
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index]!;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const padding = Math.max(
    0.5,
    size / 2 * (1 + Math.max(0, sizeJitter) + Math.max(0, scatter) * 2)
  ) + 2;
  return {
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + padding * 2,
    height: maxY - minY + padding * 2
  };
}

function bounded(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const finite = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.max(minimum, Math.min(maximum, finite));
}

function isPaintBrushMode(value: unknown): value is PaintBrushMode {
  return value === "normal" || value === "dissolve" || value === "airbrush"
    || value === "icon" || value === "blur" || value === "sharpen" || value === "erase";
}

function isPaintFalloff(value: unknown): value is PaintFalloff {
  return value === "linear" || value === "exponential" || value === "soft";
}

function isPaintIconRotationMode(value: unknown): value is PaintIconRotationMode {
  return value === "fixed" || value === "follow-path";
}

function isPaintIconTintMode(value: unknown): value is PaintIconTintMode {
  return value === "none" || value === "tint" || value === "colorize";
}

function isBoundaryPlacement(value: unknown): value is BoundaryPlacement {
  return value === "above" || value === "below";
}
