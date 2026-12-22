import type { MapStyle } from "./types";

export const BOUNDARY_STYLE_KEYS = [
  "borderColor",
  "borderWidth",
  "borderLineStyle",
  "internalDashLength",
  "internalDashGap",
  "seaBorderColor",
  "seaBorderWidth",
  "seaBorderLineStyle",
  "seaInternalDashLength",
  "seaInternalDashGap",
  "coastColor",
  "coastWidth",
  "coastLineStyle",
  "coastEffectMode",
  "coastGlowEnabled",
  "coastGlowPlacement",
  "coastGlowColor",
  "coastGlowWidth",
  "coastGlowOffset",
  "coastGlowOpacity",
  "coastShadowEnabled",
  "coastShadowColor",
  "coastShadowWidth",
  "coastShadowOffset",
  "coastShadowOpacity"
] as const satisfies readonly (keyof MapStyle)[];

const BOUNDARY_STYLE_KEY_SET = new Set<keyof MapStyle>(BOUNDARY_STYLE_KEYS);

export function isBoundaryOnlyStylePatch(values: Partial<MapStyle>): boolean {
  const keys = Object.keys(values) as Array<keyof MapStyle>;
  return keys.length > 0 && keys.every((key) => BOUNDARY_STYLE_KEY_SET.has(key));
}

export function hasBoundaryStyleKeys(values: Partial<MapStyle>): boolean {
  return (Object.keys(values) as Array<keyof MapStyle>).some((key) => BOUNDARY_STYLE_KEY_SET.has(key));
}
