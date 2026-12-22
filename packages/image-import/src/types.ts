import type { MapDocument, TerrainColorMode } from "@wc2/domain";

export type ImageImportMode = "mask" | "smart";
export type AreaLimitMergePriority = "land" | "sea";

export type ImageImportStage = "sampling" | "terrain" | "regions" | "capacity" | "partition" | "compaction" | "geometry";

export interface ImageImportProgress {
  stage: ImageImportStage;
  completed?: number;
  total?: number;
}

export interface ImageImportOptions {
  mapId: number;
  name: string;
  mode: ImageImportMode;
  terrainColorMode?: TerrainColorMode;
  gridSize?: number;
  clusterCount?: number;
  minComponentCells?: number;
  wrapX?: boolean;
  transparentThreshold?: number;
  mapWidth?: number;
  mapHeight?: number;
  targetAreaCount?: number;
  colorTolerance?: number;
  landAreaCountRatio?: number;
  areaLimitMergePriority?: AreaLimitMergePriority;
  subdivideAreas?: boolean;
  reuseExistingAreas?: boolean;
  strictSourceRegions?: boolean;
  strictSubdivision?: boolean;
  strictMinRegionPixels?: number;
}

export interface ImageImportResult {
  map: MapDocument;
  warnings: string[];
  detectedAreas: number;
}

export interface Rgb {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface RgbBuffer extends Iterable<Rgb> {
  readonly length: number;
  colorAt(index: number): Rgb;
  setColor(index: number, color: Rgb): void;
  slice(): RgbBuffer;
}

export type RgbSource = readonly Rgb[] | RgbBuffer;

export interface Component {
  source: number;
  cells: readonly number[] | Int32Array;
  color: Rgb;
}

export interface RegionPartition {
  areaIds: Int16Array;
  sources: number[];
  colors: Rgb[];
  terrainAreaCounts?: ReadonlyMap<number, number>;
}
