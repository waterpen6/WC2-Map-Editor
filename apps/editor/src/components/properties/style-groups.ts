import { DEFAULT_MAP_STYLE, type MapStyle } from "@wc2/domain";

export const GLOBAL_COLOR_KEYS = [
  "oceanColor",
  "landColor",
  "landTextureFollowsColor",
  "oceanTextureFollowsColor",
  "selectedColor",
  "blockedColor",
  "labelColor",
  "labelStrokeColor"
] as const satisfies readonly (keyof MapStyle)[];

export const LAND_BOUNDARY_KEYS = [
  "borderColor",
  "borderWidth",
  "borderLineStyle",
  "internalDashLength",
  "internalDashGap"
] as const satisfies readonly (keyof MapStyle)[];

export const SEA_BOUNDARY_KEYS = [
  "seaBorderColor",
  "seaBorderWidth",
  "seaBorderLineStyle",
  "seaInternalDashLength",
  "seaInternalDashGap"
] as const satisfies readonly (keyof MapStyle)[];

export const COASTLINE_KEYS = ["coastColor", "coastWidth", "coastLineStyle"] as const satisfies readonly (keyof MapStyle)[];

export const COAST_EFFECT_KEYS = [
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

export const LAND_TEXTURE_STYLE_KEYS = [
  "landTextureOpacity",
  "landTextureScale",
  "landTextureTint",
  "landTextureTintStrength"
] as const satisfies readonly (keyof MapStyle)[];

export const OCEAN_TEXTURE_STYLE_KEYS = [
  "oceanTextureOpacity",
  "oceanTextureScale",
  "oceanTextureTint",
  "oceanTextureTintStrength"
] as const satisfies readonly (keyof MapStyle)[];

export function defaultStyleValues(keys: readonly (keyof MapStyle)[]): Partial<MapStyle> {
  return Object.fromEntries(keys.map((key) => [key, DEFAULT_MAP_STYLE[key] ?? false])) as Partial<MapStyle>;
}
