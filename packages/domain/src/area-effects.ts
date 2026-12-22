import type { AreaEffectPreset, AreaEffects } from "./types";
import { t } from "@wc2/i18n";

export const DEFAULT_AREA_EFFECTS: AreaEffects = Object.freeze({
  opacity: 1,
  contrast: 1,
  exposure: 0,
  gaussianBlur: 0,
  sharpen: 0,
  noise: 0,
  dustAndScratches: 0,
  emboss: 0,
  pointillize: 0,
  highPass: 0,
  stylize: 0,
  extrude: 0,
  wave: 0,
  ripple: 0,
  squeeze: 0,
  distort: 0,
  stretch: 0
});

const LIMITS: Record<keyof AreaEffects, readonly [number, number]> = {
  opacity: [0, 1],
  contrast: [0.25, 3],
  exposure: [-3, 3],
  gaussianBlur: [0, 24],
  sharpen: [0, 2],
  noise: [0, 1],
  dustAndScratches: [0, 1],
  emboss: [0, 1],
  pointillize: [0, 1],
  highPass: [0, 1],
  stylize: [0, 1],
  extrude: [0, 1],
  wave: [0, 1],
  ripple: [0, 1],
  squeeze: [-1, 1],
  distort: [0, 1],
  stretch: [-1, 1]
};

export function normalizeAreaEffects(value: unknown): AreaEffects {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Partial<Record<keyof AreaEffects, unknown>>
    : {};
  const result = { ...DEFAULT_AREA_EFFECTS };
  for (const key of Object.keys(LIMITS) as Array<keyof AreaEffects>) {
    const candidate = source[key];
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) continue;
    const [minimum, maximum] = LIMITS[key];
    result[key] = Math.max(minimum, Math.min(maximum, candidate));
  }
  return result;
}

export function isDefaultAreaEffects(effects: AreaEffects): boolean {
  return (Object.keys(DEFAULT_AREA_EFFECTS) as Array<keyof AreaEffects>)
    .every((key) => effects[key] === DEFAULT_AREA_EFFECTS[key]);
}

export function createAreaEffectPreset(name: string, effects: AreaEffects): AreaEffectPreset {
  return {
    format: "wc2-area-effects",
    version: 1,
    name: name.trim().slice(0, 120) || t("effects.areaEffects"),
    effects: normalizeAreaEffects(effects)
  };
}

export function parseAreaEffectPreset(value: unknown): AreaEffectPreset {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("error.effectPresetInvalid"));
  const source = value as Partial<AreaEffectPreset>;
  if (source.format !== "wc2-area-effects" || source.version !== 1) throw new Error(t("error.effectPresetInvalid"));
  return createAreaEffectPreset(typeof source.name === "string" ? source.name : t("effects.areaEffects"), source.effects as AreaEffects);
}
