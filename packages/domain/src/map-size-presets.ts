import { MAX_NATIVE_AREA_COUNT, NATIVE_GRID_SIZE } from "./types";

export type MapSizePresetId = "standard" | "large" | "ultra" | "custom";

export interface MapSizePreset {
  id: MapSizePresetId;
  label: string;
  description: string;
  width: number;
  height: number;
  minAreaCount: number;
  maxAreaCount: number;
  targetAreaCount: number;
  gridWidth: number;
  gridHeight: number;
}

const MIN_GENERATED_AREA_COUNT = 2;

const PRESETS: Record<MapSizePresetId, MapSizePreset> = {
  standard: {
    id: "standard",
    get label() { return t("mapSize.standard"); },
    get description() { return t("mapSize.standardDescription"); },
    width: 8000,
    height: 3504,
    minAreaCount: MIN_GENERATED_AREA_COUNT,
    maxAreaCount: MAX_NATIVE_AREA_COUNT,
    targetAreaCount: 1947,
    gridWidth: 1000,
    gridHeight: 438
  },
  large: {
    id: "large",
    get label() { return t("mapSize.large"); },
    get description() { return t("mapSize.largeDescription"); },
    width: 16000,
    height: 7000,
    minAreaCount: MIN_GENERATED_AREA_COUNT,
    maxAreaCount: MAX_NATIVE_AREA_COUNT,
    targetAreaCount: 3000,
    gridWidth: 2000,
    gridHeight: 875
  },
  ultra: {
    id: "ultra",
    get label() { return t("mapSize.ultra"); },
    get description() { return t("mapSize.ultraDescription"); },
    width: 32000,
    height: 14000,
    minAreaCount: MIN_GENERATED_AREA_COUNT,
    maxAreaCount: MAX_NATIVE_AREA_COUNT,
    targetAreaCount: 5000,
    gridWidth: 4000,
    gridHeight: 1750
  },
  custom: {
    id: "custom",
    get label() { return t("mapSize.custom"); },
    get description() { return t("mapSize.customDescription"); },
    width: 8000,
    height: 3504,
    minAreaCount: 1,
    maxAreaCount: MAX_NATIVE_AREA_COUNT,
    targetAreaCount: 1947,
    gridWidth: 1000,
    gridHeight: 438
  }
};

export const DEFAULT_MAP_SIZE_PRESET_ID: MapSizePresetId = "standard";
export const MAP_SIZE_PRESETS = Object.values(PRESETS);

export function getMapSizePreset(id: MapSizePresetId, size?: { width: number; height: number }): MapSizePreset {
  const preset = PRESETS[id];
  if (id !== "custom" || !size) return preset;
  return {
    ...preset, width: size.width, height: size.height,
    gridWidth: Math.ceil(size.width / NATIVE_GRID_SIZE),
    gridHeight: Math.ceil(size.height / NATIVE_GRID_SIZE)
  };
}

export function matchMapSizePreset(width: number, height: number): MapSizePresetId | null {
  return MAP_SIZE_PRESETS.find((preset) => preset.width === width && preset.height === height)?.id ?? null;
}
import { t } from "@wc2/i18n";
