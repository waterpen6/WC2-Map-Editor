import type { MapStyle } from "@wc2/domain";

export const COAST_EFFECT_MASK_OVERLAP_PX = 0.75;

export interface CoastEffectRenderMetrics {
  shadowDiameter: number;
  shadowOffset: number;
  glowWideDiameter: number;
  glowDiameter: number;
  glowOffset: number;
  mapExtent: number;
}

export function coastEffectRenderMetrics(style: MapStyle, zoom: number): CoastEffectRenderMetrics {
  const safeZoom = Math.max(zoom, 0.0001);
  const screenScale = Math.min(1, safeZoom);
  const glowScreenExtent = style.coastGlowEnabled
    ? style.coastGlowOffset + style.coastGlowWidth * 1.55
    : 0;
  const shadowScreenExtent = style.coastShadowEnabled
    ? style.coastShadowOffset + style.coastShadowWidth
    : 0;

  return {
    shadowDiameter: style.coastShadowWidth * 2 * screenScale,
    shadowOffset: style.coastShadowOffset * screenScale,
    glowWideDiameter: style.coastGlowWidth * 3.1 * screenScale,
    glowDiameter: style.coastGlowWidth * 2 * screenScale,
    glowOffset: style.coastGlowOffset * screenScale,
    mapExtent: Math.max(glowScreenExtent, shadowScreenExtent) * screenScale / safeZoom
  };
}

export function boundaryVisiblePaddingInMap(
  style: MapStyle,
  zoom: number,
  gridSize: number,
  effectMapExtent: number
): number {
  const widestScreenStroke = Math.max(style.borderWidth, style.seaBorderWidth, style.coastWidth);
  const screenStrokeExtentInMap = widestScreenStroke / Math.max(zoom, 0.0001);
  return Math.max(screenStrokeExtentInMap, effectMapExtent) + gridSize * 2;
}
