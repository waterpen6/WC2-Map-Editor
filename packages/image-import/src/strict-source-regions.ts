import { MAX_NATIVE_AREA_ID, MAX_IMAGE_MINIMUM_PIXELS, NATIVE_GRID_SIZE, createMapDocument, normalizeMapDimensions,
  placeAreaArmyAnchors, recomputeAreaGeometry } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { mergeSourceRegions } from './merge-source-regions';
import type { ImageImportOptions, ImageImportProgress, ImageImportResult } from "./types";

import { recognizeSourceFills, type SourceFillCache } from './source-fill-regions';
import { installSourceContours, type SourceContourCache } from './source-contours';
import { subdivideSourceRegions, strictSubdivisionWarnings } from './strict-subdivision';
import { fitRegionGrid } from './fit-region-grid';

export interface StrictSourceCache {
  fills: SourceFillCache;
  contours: SourceContourCache;
}

function prepareStrictRegions(image: ImageData, options: ImageImportOptions,
  onProgress?: (progress: ImageImportProgress) => void, cache?: StrictSourceCache, compactRaster = false) {
  const { width, height } = normalizeMapDimensions(options.mapWidth ?? image.width * NATIVE_GRID_SIZE,
    options.mapHeight ?? image.height * NATIVE_GRID_SIZE);
  const scaleX = width / NATIVE_GRID_SIZE / image.width;
  const scaleY = height / NATIVE_GRID_SIZE / image.height;
  const minimum = options.strictMinRegionPixels ?? 16;
  if (!Number.isInteger(minimum) || minimum < 0 || minimum > MAX_IMAGE_MINIMUM_PIXELS) throw new Error(t("error.imageStrictMinimum"));
  const threshold = options.transparentThreshold ?? 24;
  onProgress?.({ stage: "regions" });
  if (cache && (cache.fills.analysis?.image !== image || cache.fills.analysis?.threshold !== threshold)) {
    cache.contours = { fits: new Map() };
  }
  let source = recognizeSourceFills(image, threshold, options.colorTolerance ?? 18, options.terrainColorMode, cache?.fills);
  const sourceCount = source.sizes.length;
  onProgress?.({ stage: "terrain" });
  const exterior = lineDrawingExterior(source, image.width, image.height, options.terrainColorMode);
  let sea = exterior === null
    ? new Set(source.fillByRegion.flatMap((fill, region) => source.seaFills.has(fill) ? [region] : []))
    : new Set([exterior]);
  onProgress?.({ stage: "capacity" });
  let cleaned = mergeSourceRegions(source, image.width, image.height, minimum, sea);
  const ids = new Map<number, number>();
  let labelToArea = new Int32Array(source.sizes.length).fill(-1);
  const sourceToArea = new Int32Array(source.sizes.length).fill(-1);
  const protectedOwner = new Map<number, number>();
  let changedPixels = 0;
  for (let cell = 0; cell < cleaned.length; cell++) {
    const label = cleaned[cell]!;
    if (label < 0) continue;
    let id = labelToArea[label]!;
    if (id < 0) { id = ids.size; ids.set(label, id); labelToArea[label] = id; }
    const original = source.labels[cell]!;
    if (original !== label) changedPixels++;
    
    if (source.sizes[original]! >= minimum) {
      if (original !== label || sourceToArea[original]! >= 0 && sourceToArea[original] !== id
        || protectedOwner.has(id) && protectedOwner.get(id) !== original) {
        throw new Error(t("error.imageStrictInvariant"));
      }
      if (sourceToArea[original]! < 0) {
        sourceToArea[original] = id;
        protectedOwner.set(id, original);
      }
    }
  }
  if (ids.size > MAX_NATIVE_AREA_ID + 1) throw new Error(t("error.imageShapeCapacity"));
  if (options.strictSubdivision) {
    const divided = subdivideSourceRegions(source, cleaned, sea, image.width, image.height, options);
    source = divided.source; cleaned = divided.labels; sea = divided.sea;
    ids.clear();
    labelToArea = Int32Array.from(source.sizes, (_, id) => { ids.set(id, id); return id; });
    if (ids.size > MAX_NATIVE_AREA_ID + 1) throw new Error(t("error.imageShapeCapacity"));
  }
  const compact = compactRaster && Number.isInteger(scaleX) && scaleX >= 1 && scaleY === scaleX;
  const gridSize = compact ? NATIVE_GRID_SIZE * scaleX : NATIVE_GRID_SIZE;
  const gridWidth = width / gridSize, gridHeight = height / gridSize;
  const areaIds = new Int16Array(gridWidth * gridHeight).fill(-1);
  const seen = new Uint8Array(ids.size);
  for (let y = 0; y < gridHeight; y++) for (let x = 0; x < gridWidth; x++) {
    const sourceX = compact ? x : Math.min(image.width - 1, Math.floor((x + .5) / scaleX));
    const sourceY = compact ? y : Math.min(image.height - 1, Math.floor((y + .5) / scaleY));
    const label = cleaned[sourceY * image.width + sourceX]!;
    if (label >= 0) {
      const id = labelToArea[label]!;
      areaIds[y * gridWidth + x] = id;
      seen[id] = 1;
    }
  }
  if (seen.some(value => value === 0)) {
    const originalLabels = [...ids.keys()];
    const owners = fitRegionGrid(areaIds, gridWidth, gridHeight,
      Int16Array.from(cleaned, label => label < 0 ? -1 : labelToArea[label]!),
      image.width, image.height, Uint8Array.from(originalLabels, label => Number(!sea.has(label))));
    const mergedLabels = Int32Array.from(labelToArea, id => id < 0 ? -1 : originalLabels[owners[id]!]!);
    cleaned = Int32Array.from(cleaned, label => label < 0 ? -1 : mergedLabels[label]!);
    ids.clear();
    for (let id = 0; id < owners.length; id++) {
      if (owners[id] === id) ids.set(originalLabels[id]!, ids.size);
    }
    for (let cell = 0; cell < areaIds.length; cell++) {
      const id = areaIds[cell]!;
      if (id >= 0) areaIds[cell] = ids.get(originalLabels[id]!)!;
    }
  }
  return { width, height, gridSize, gridWidth, gridHeight, areaIds, source, cleaned, ids, sea,
    minimum, threshold, changedPixels, exterior, sourceCount };
}

export function strictImageDataToRegions(image: ImageData, options: ImageImportOptions,
  cache?: StrictSourceCache, onProgress?: (progress: ImageImportProgress) => void) {
  const prepared = prepareStrictRegions(image, options, onProgress, cache, true);
  return { width: prepared.width, height: prepared.height, columns: prepared.gridWidth, rows: prepared.gridHeight,
    areaIds: prepared.areaIds, terrain: Uint8Array.from(prepared.ids.keys(), label => Number(!prepared.sea.has(label))),
    minimum: prepared.minimum, tolerance: options.colorTolerance ?? 18 };
}

export function strictImageDataToMap(image: ImageData, options: ImageImportOptions,
  onProgress?: (progress: ImageImportProgress) => void, cache?: StrictSourceCache, compactRaster = false,
  contours: typeof installSourceContours = installSourceContours): ImageImportResult {
  const { width, height, gridSize, gridWidth, gridHeight, areaIds, source, cleaned, ids, sea,
    minimum, threshold, changedPixels, exterior, sourceCount } = prepareStrictRegions(image, options, onProgress, cache, compactRaster);
  onProgress?.({ stage: "geometry" });
  const map = createMapDocument(options.mapId, options.name, gridWidth * NATIVE_GRID_SIZE, gridHeight * NATIVE_GRID_SIZE, areaIds);
  map.width = width; map.height = height; map.gridSize = gridSize;
  map.wrapX = options.wrapX ?? true;
  map.imageImport = {
    mode: "smart", terrainColorMode: options.terrainColorMode ?? "light-land", clusterCount: options.clusterCount ?? 24,
    minComponentCells: options.minComponentCells ?? 2, colorTolerance: options.colorTolerance ?? 18,
    transparentThreshold: threshold, strictSourceRegions: true, strictMinRegionPixels: minimum,
    strictSubdivision: options.strictSubdivision === true,
    ...(options.strictSubdivision ? { targetAreaCount: options.targetAreaCount, landAreaCountRatio: options.landAreaCountRatio } : {}),
    reuseExistingAreas: true, subdivideAreas: true
  };
  recomputeAreaGeometry(map);
  for (const [label, id] of ids) {
    const area = map.areas[id]!;
    area.terrain = sea.has(label) ? "sea" : "land";
    area.color = area.terrain === "sea" ? map.style.oceanColor : map.style.landColor;
    area.usesGlobalColor = true;
  }
  contours(map, image, source, cleaned, ids, cache?.contours, compactRaster);
  if (!compactRaster) placeAreaArmyAnchors(map, new Set(ids.values()));
  const warnings = [t("warning.imageStrictRegions", {
    source: sourceCount, actual: ids.size, pixels: changedPixels, minimum
  })];
  if (exterior !== null) warnings.push(t("warning.imageLineArtTerrain"));
  const result = { map, detectedAreas: ids.size, warnings };
  strictSubdivisionWarnings(options, result);
  return result;
}

function lineDrawingExterior(source: ReturnType<typeof recognizeSourceFills>, width: number, height: number,
  mode: ImageImportOptions["terrainColorMode"]): number | null {
  if (mode === "dark-land") return null;
  if (source.sizes.length === 1) return null;
  
  if (source.labels.some(label => label < 0)) return null;
  let paper = 0, total = 0;
  for (let label = 0; label < source.sizes.length; label++) {
    const color = source.palette[label]!, size = source.sizes[label]!;
    total += size;
    if (Math.min(color.r, color.g, color.b) >= 200
      && Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b) <= 16) paper += size;
  }
  if (paper < total * 0.98) return null;
  const edges = new Set<number>();
  for (let x = 0; x < width; x++) {
    edges.add(source.labels[x]!);
    edges.add(source.labels[(height - 1) * width + x]!);
  }
  for (let y = 0; y < height; y++) {
    edges.add(source.labels[y * width]!);
    edges.add(source.labels[(y + 1) * width - 1]!);
  }
  let exterior = -1;
  for (const label of edges) {
    if (label >= 0 && (exterior < 0 || source.sizes[label]! > source.sizes[exterior]!)) exterior = label;
  }
  if (exterior < 0 || source.sizes[exterior]! < total * 0.1) throw new Error(t("error.imageTerrainContrast"));
  return exterior;
}
