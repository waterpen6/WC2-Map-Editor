import { DEFAULT_AREA_EFFECTS, areaDisplayColor, areaVisualTerrain, type AreaEffectOverride, type MapDocument, type Rect } from "@wc2/domain";
import { createAreaFillPathFactory } from "./area-fill-path";



export function drawAreaColorFills(context: CanvasRenderingContext2D, map: MapDocument, visible: Rect,
  override: AreaEffectOverride | null = null,
  pathFor: (areaId: number) => Path2D | null = createAreaFillPathFactory(map),
  opaqueBaseColor?: string | null): void {
  if (map.sourceColorGrid) return;
  const rgb = (hex: string): number[] => { const value = parseInt(hex.slice(1), 16); return [value >> 16, value >> 8 & 255, value & 255]; };
  const ocean = rgb(map.style.oceanColor);
  for (const area of Object.values(map.areas)) {
    if (areaVisualTerrain(area) !== "land" || area.bounds.x > visible.x + visible.width || area.bounds.y > visible.y + visible.height
      || area.bounds.x + area.bounds.width < visible.x || area.bounds.y + area.bounds.height < visible.y) continue;
    const effects = override?.targetAreaIds.has(area.id) ? { ...area.effects, [override.key]: override.value } : area.effects;
    if ((Object.keys(DEFAULT_AREA_EFFECTS) as Array<keyof typeof DEFAULT_AREA_EFFECTS>)
      .some(key => key !== "opacity" && key !== "contrast" && key !== "exposure" && effects[key] !== DEFAULT_AREA_EFFECTS[key])) continue;
    const color = rgb(areaDisplayColor(map, area)).map((value, c) =>
      Math.round(Math.max(0, Math.min(255, (value * 2 ** effects.exposure - 128) * effects.contrast + 128)) * effects.opacity + ocean[c]! * (1 - effects.opacity)));
    const fill = `rgb(${color.join(",")})`;
    if (fill === opaqueBaseColor) continue;
    const path = pathFor(area.id); if (!path) continue;
    context.fillStyle = fill; context.fill(path, "evenodd");
  }
}
