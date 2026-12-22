import { DEFAULT_MAP_STYLE } from "./defaults";
import { normalizeBoundaryPlacement } from "./map-object-order";
import type { MapStyle, MapStylePreset } from "./types";
import { t } from "@wc2/i18n";

export function createMapStylePreset(name: string, style: MapStyle): MapStylePreset {
  return {
    format: "wc2-map-style",
    version: 1,
    name: name.trim().slice(0, 120) || t("properties.style"),
    style: normalizeMapStyle(style)
  };
}

export function parseMapStylePreset(value: unknown): MapStylePreset {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("error.stylePresetInvalid"));
  const source = value as Partial<MapStylePreset>;
  if (source.format !== "wc2-map-style" || source.version !== 1) throw new Error(t("error.stylePresetInvalid"));
  return createMapStylePreset(typeof source.name === "string" ? source.name : t("properties.style"), source.style as MapStyle);
}

export function normalizeMapStyle(value: unknown): MapStyle {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  for (const key of ['landTextureFollowsColor', 'oceanTextureFollowsColor']) {
    if (source[key] !== undefined && typeof source[key] !== 'boolean') throw new Error(t('error.stylePresetInvalid'));
  }
  const borderColor = color(source.borderColor, DEFAULT_MAP_STYLE.borderColor);
  const borderWidth = bounded(source.borderWidth, DEFAULT_MAP_STYLE.borderWidth, 0.1, 20);
  const borderLineStyle = lineStyle(source.borderLineStyle, DEFAULT_MAP_STYLE.borderLineStyle);
  const internalDashLength = bounded(source.internalDashLength, DEFAULT_MAP_STYLE.internalDashLength, 1, 40);
  const internalDashGap = bounded(source.internalDashGap, DEFAULT_MAP_STYLE.internalDashGap, 1, 40);
  const legacyTextureOpacity = bounded(
    source.textureOpacity,
    DEFAULT_MAP_STYLE.landTextureOpacity,
    0,
    1
  );
  const legacyTextureScale = bounded(
    source.textureScale,
    DEFAULT_MAP_STYLE.landTextureScale,
    0.1,
    4
  );
  return {
    oceanColor: color(source.oceanColor, DEFAULT_MAP_STYLE.oceanColor),
    landColor: color(source.landColor, DEFAULT_MAP_STYLE.landColor),
    borderColor,
    borderWidth,
    borderLineStyle,
    internalDashLength,
    internalDashGap,
    seaBorderColor: color(source.seaBorderColor, borderColor),
    seaBorderWidth: bounded(source.seaBorderWidth, borderWidth, 0.1, 20),
    seaBorderLineStyle: lineStyle(source.seaBorderLineStyle, borderLineStyle),
    seaInternalDashLength: bounded(source.seaInternalDashLength, internalDashLength, 1, 40),
    seaInternalDashGap: bounded(source.seaInternalDashGap, internalDashGap, 1, 40),
    coastColor: color(source.coastColor, DEFAULT_MAP_STYLE.coastColor),
    coastWidth: bounded(source.coastWidth, DEFAULT_MAP_STYLE.coastWidth, 0.1, 40),
    coastLineStyle: lineStyle(source.coastLineStyle, DEFAULT_MAP_STYLE.coastLineStyle),
    coastEffectMode: effectMode(source.coastEffectMode, DEFAULT_MAP_STYLE.coastEffectMode),
    coastGlowEnabled: boolean(source.coastGlowEnabled, DEFAULT_MAP_STYLE.coastGlowEnabled),
    coastGlowPlacement: glowPlacement(source.coastGlowPlacement, DEFAULT_MAP_STYLE.coastGlowPlacement),
    coastGlowColor: color(source.coastGlowColor, DEFAULT_MAP_STYLE.coastGlowColor),
    coastGlowWidth: bounded(source.coastGlowWidth, DEFAULT_MAP_STYLE.coastGlowWidth, 0, 100),
    coastGlowOffset: bounded(source.coastGlowOffset, DEFAULT_MAP_STYLE.coastGlowOffset, 0, 100),
    coastGlowOpacity: bounded(source.coastGlowOpacity, DEFAULT_MAP_STYLE.coastGlowOpacity, 0, 1),
    coastShadowEnabled: boolean(source.coastShadowEnabled, DEFAULT_MAP_STYLE.coastShadowEnabled),
    coastShadowColor: color(source.coastShadowColor, DEFAULT_MAP_STYLE.coastShadowColor),
    coastShadowWidth: bounded(source.coastShadowWidth, DEFAULT_MAP_STYLE.coastShadowWidth, 0, 100),
    coastShadowOffset: bounded(source.coastShadowOffset, DEFAULT_MAP_STYLE.coastShadowOffset, 0, 100),
    coastShadowOpacity: bounded(source.coastShadowOpacity, DEFAULT_MAP_STYLE.coastShadowOpacity, 0, 1),
    landTextureOpacity: bounded(source.landTextureOpacity, legacyTextureOpacity, 0, 1),
    landTextureScale: bounded(source.landTextureScale, legacyTextureScale, 0.1, 4),
    landTextureTint: color(source.landTextureTint, DEFAULT_MAP_STYLE.landTextureTint),
    ...(source.landTextureFollowsColor === undefined ? {} : { landTextureFollowsColor: source.landTextureFollowsColor as boolean }),
    landTextureTintStrength: bounded(
      source.landTextureTintStrength,
      DEFAULT_MAP_STYLE.landTextureTintStrength,
      0,
      1
    ),
    oceanTextureOpacity: bounded(
      source.oceanTextureOpacity,
      DEFAULT_MAP_STYLE.oceanTextureOpacity,
      0,
      1
    ),
    oceanTextureScale: bounded(source.oceanTextureScale, legacyTextureScale, 0.1, 4),
    oceanTextureTint: color(source.oceanTextureTint, DEFAULT_MAP_STYLE.oceanTextureTint),
    ...(source.oceanTextureFollowsColor === undefined ? {} : { oceanTextureFollowsColor: source.oceanTextureFollowsColor as boolean }),
    oceanTextureTintStrength: bounded(
      source.oceanTextureTintStrength,
      DEFAULT_MAP_STYLE.oceanTextureTintStrength,
      0,
      1
    ),
    selectedColor: color(source.selectedColor, DEFAULT_MAP_STYLE.selectedColor),
    blockedColor: color(source.blockedColor, DEFAULT_MAP_STYLE.blockedColor),
    labelColor: color(source.labelColor, DEFAULT_MAP_STYLE.labelColor),
    labelStrokeColor: color(source.labelStrokeColor, DEFAULT_MAP_STYLE.labelStrokeColor),
    objectBoundaryPlacement: normalizeBoundaryPlacement(
      source.objectBoundaryPlacement,
      DEFAULT_MAP_STYLE.objectBoundaryPlacement
    )
  };
}

function bounded(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.max(minimum, Math.min(maximum, number));
}

function color(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function glowPlacement(
  value: unknown,
  fallback: MapStyle["coastGlowPlacement"]
): MapStyle["coastGlowPlacement"] {
  return value === "inner" || value === "outer" ? value : fallback;
}

function effectMode(
  value: unknown,
  fallback: MapStyle["coastEffectMode"]
): MapStyle["coastEffectMode"] {
  return value === "solid" || value === "gradient" ? value : fallback;
}

function lineStyle(value: unknown, fallback: MapStyle["borderLineStyle"]): MapStyle["borderLineStyle"] {
  return value === "solid" || value === "dashed" ? value : fallback;
}
