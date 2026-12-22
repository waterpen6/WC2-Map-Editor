import { NATIVE_GRID_SIZE } from "./types";
import { t } from "@wc2/i18n";

export const MAX_MAP_WIDTH = 0x7fffffff;
export const MAX_MAP_HEIGHT = 0x7fffffff;

export const MAX_MAP_RASTER_BYTES = 0x7fffffff;
export const MAX_MAP_CELLS = Math.floor((MAX_MAP_RASTER_BYTES - 8) / 2);
export const MAX_PROJECT_MAPS = 32;
export const MAX_MAP_ID = 39_999;
export const MAX_MAP_NAME_LENGTH = 200;
export const MAX_AREA_NAME_LENGTH = 200;
export const MIN_AREA_TAX = -9999;
export const MAX_AREA_TAX = 9999;
export const MAX_AREA_TAGS = 32;
export const MAX_AREA_TAG_LENGTH = 200;
export const MAX_MAP_OBJECT_ID_LENGTH = 100;
export const MAX_MAP_OBJECT_NAME_LENGTH = 200;
export const MAX_MAP_LABEL_LENGTH = 500;
export const MAX_MAP_LABEL_FONT_LENGTH = 200;
export const MIN_MAP_OBJECT_SCALE = 0.001;

export function normalizeMapDimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error(t("error.mapDimensionPositiveInteger"));
  }
  const dimensions = {
    width: Math.ceil(width / NATIVE_GRID_SIZE) * NATIVE_GRID_SIZE,
    height: Math.ceil(height / NATIVE_GRID_SIZE) * NATIVE_GRID_SIZE
  };
  assertMapDimensions(dimensions.width, dimensions.height);
  return dimensions;
}

export function assertMapDimensions(width: number, height: number): void {
  if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error(t("error.mapDimensionNumber"));
  if (width < NATIVE_GRID_SIZE || height < NATIVE_GRID_SIZE) throw new Error(t("error.mapDimensionMinimum"));
  if (width > MAX_MAP_WIDTH || height > MAX_MAP_HEIGHT) {
    throw new Error(t("error.mapDimensionMaximum", { width: MAX_MAP_WIDTH, height: MAX_MAP_HEIGHT }));
  }
  if (width % NATIVE_GRID_SIZE !== 0 || height % NATIVE_GRID_SIZE !== 0) {
    throw new Error(t("error.mapDimensionMultiple", { size: NATIVE_GRID_SIZE }));
  }
  const cells = (width / NATIVE_GRID_SIZE) * (height / NATIVE_GRID_SIZE);
  if (!Number.isSafeInteger(cells) || cells > MAX_MAP_CELLS) throw new Error(t("error.mapStorageOverflow"));
}
