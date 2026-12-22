import type { MapArea, MapDocument, TerrainType } from "./types";

export function areaVisualTerrain(area: MapArea): TerrainType;
export function areaVisualTerrain(area: MapArea | undefined): TerrainType | undefined;
export function areaVisualTerrain(area: MapArea | undefined): TerrainType | undefined {
  return area?.visualTerrain ?? area?.terrain;
}

export function areaDisplayColor(map: MapDocument, area: MapArea): string {
  if (areaVisualTerrain(area) === "sea") return map.style.oceanColor;
  return area.usesGlobalColor ? map.style.landColor : area.color;
}

export interface PaddedLandField {
  colors: Int32Array;
  areaIds: Int16Array;
}

export function createPaddedLandField(map: MapDocument): PaddedLandField {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const colors = new Int32Array(map.areaIds.length);
  colors.fill(-1);
  const areaIds = new Int16Array(map.areaIds.length);
  areaIds.fill(-1);
  const queue = new Int32Array(map.areaIds.length);
  const palette = new Map<string, number>();
  let tail = 0;
  for (let index = 0; index < map.areaIds.length; index += 1) {
    const area = map.areas[map.areaIds[index] ?? -1];
    if (!area || areaVisualTerrain(area) !== "land") continue;
    const source = areaDisplayColor(map, area);
    let color = palette.get(source);
    if (color === undefined) {
      color = packedColor(source);
      palette.set(source, color);
    }
    colors[index] = color;
    areaIds[index] = area.id;
    queue[tail++] = index;
  }
  if (tail === 0) {
    colors.fill(packedColor(map.style.landColor));
    return { colors, areaIds };
  }
  let head = 0;
  const append = (index: number, color: number, areaId: number): void => {
    if (index < 0 || colors[index] !== -1) return;
    colors[index] = color;
    areaIds[index] = areaId;
    queue[tail++] = index;
  };
  while (head < tail) {
    const index = queue[head++]!;
    const color = colors[index]!;
    const areaId = areaIds[index]!;
    const x = index % gridWidth;
    const y = Math.floor(index / gridWidth);
    append(x > 0 ? index - 1 : map.wrapX ? index + gridWidth - 1 : -1, color, areaId);
    append(x + 1 < gridWidth ? index + 1 : map.wrapX ? index - gridWidth + 1 : -1, color, areaId);
    append(y > 0 ? index - gridWidth : -1, color, areaId);
    append(y + 1 < gridHeight ? index + gridWidth : -1, color, areaId);
  }
  return { colors, areaIds };
}

export function createPaddedLandColorGrid(map: MapDocument): Int32Array {
  return createPaddedLandField(map).colors;
}

function packedColor(hex: string): number {
  const normalized = hex.replace("#", "");
  const expanded = normalized.length === 3
    ? normalized.split("").map((part) => part + part).join("")
    : normalized;
  const value = Number.parseInt(expanded, 16);
  return Number.isFinite(value) ? value & 0xffffff : 0x808080;
}
