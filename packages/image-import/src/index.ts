import {
  MAX_NATIVE_AREA_ID,
  NATIVE_GRID_SIZE,
  createMapDocument,
  normalizeMapDimensions,
  recomputeAreaGeometry,
  repairDisconnectedMapAreas,
  placeAreaArmyAnchors
} from "@wc2/domain";
import { t } from "@wc2/i18n";
import { clusterColors, colorAt, rgbToHex, sampleGridColors, sampleGridFeatureColors } from "./color-analysis";
import { fitComponentsToCapacity } from "./component-capacity";
import { connectedComponents, partitionComponents, partitionTerrainComponents, splitOversizedTerrainAreas } from "./regions";
import {
  buildTerrainMask,
  LAND_TERRAIN_SOURCE,
  SEA_TERRAIN_SOURCE,
  terrainCoverage
} from "./terrain-mask";
import {
  denoiseRegionIds,
  isDenseAreaTarget,
  mergeSmallRegionComponents,
  targetRelativeMinimumComponentCells
} from "./denoise";
import { detectExistingRegionSources } from "./existing-regions";
import { detectHighResolutionRegionSources, MINIMUM_SOURCE_REGION_PIXELS } from "./high-resolution-regions";
import { detectLineArtRegions, type LineArtRegions } from "./line-art-regions";
import { buildMaskSourceIds } from "./mask-colors";
import { buildBoundaryLineStrengths } from "./partition-guidance";
import { groupTerrainComponents } from "./terrain-grouping";
import { compactTerrainPartitionShapes } from "./terrain-partition-compactness";
import { finalizeTerrainPartitionSizes } from "./terrain-partition-size";
import { strictImageDataToMap } from "./strict-source-regions";
import type {
  ImageImportOptions,
  ImageImportProgress,
  ImageImportResult,
  RegionPartition,
  Rgb,
  RgbSource
} from "./types";

export type { AreaLimitMergePriority, ImageImportMode, ImageImportOptions, ImageImportProgress, ImageImportResult } from "./types";
export { strictImageDataToMap, strictImageDataToRegions, type StrictSourceCache } from "./strict-source-regions";
export { encodeNativeSourceContours, installNativeSourceContours, installNativeSourceContoursSteps } from './native-source-contours';
export { installSourceContours } from './source-contours';
export { prepareNativeGeneration, prepareNativeDrawing, installNativeGeneration, installNativeGenerationSteps } from './native-generation';

const DENSE_TERRAIN_COMPONENT_RATIO = 0.2;
const MAXIMUM_TERRAIN_LINE_COMPONENT_RATIO = 0.02;
const MINIMUM_TERRAIN_LINE_ASPECT = 8;
const MAXIMUM_TERRAIN_FRAME_FILL = 0.12;

function resolveMapSize(image: ImageData, options: ImageImportOptions): { width: number; height: number } {
  const hasWidth = options.mapWidth !== undefined;
  const hasHeight = options.mapHeight !== undefined;
  if (hasWidth !== hasHeight) throw new Error(t("error.mapSizePair"));
  if (hasWidth && hasHeight) return { width: options.mapWidth!, height: options.mapHeight! };
  const sourceGridSize = Math.max(1, Math.round(options.gridSize ?? NATIVE_GRID_SIZE));
  return {
    width: Math.ceil(image.width / sourceGridSize) * NATIVE_GRID_SIZE,
    height: Math.ceil(image.height / sourceGridSize) * NATIVE_GRID_SIZE
  };
}

function buildSourceIds(colors: RgbSource, options: ImageImportOptions, threshold: number): { ids: Int32Array; palette: Rgb[] } {
  if (options.mode === "mask") {
    return buildMaskSourceIds(
      colors,
      threshold,
      MAX_NATIVE_AREA_ID + 1,
      options.colorTolerance ?? 0
    );
  }

  const ids = new Int32Array(colors.length);
  ids.fill(-1);
  const palette: Rgb[] = [];
  const clustered = clusterColors(colors, options.clusterCount ?? 24, (color) => color.a > threshold);
  palette.push(...clustered.centroids);
  let opaqueIndex = 0;
  for (let index = 0; index < colors.length; index += 1) {
    if (colorAt(colors, index).a <= threshold) continue;
    ids[index] = clustered.assignments[opaqueIndex] ?? -1;
    opaqueIndex += 1;
  }
  return { ids, palette };
}

function projectSourceIds(
  source: Int32Array,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
  wrapX: boolean,
  interpolateTerrain = false
): Int32Array {
  if (sourceWidth === width && sourceHeight === height) return source;
  const result = new Int32Array(width * height);
  const sourceX = (x: number): number => wrapX
    ? ((x % sourceWidth) + sourceWidth) % sourceWidth
    : Math.max(0, Math.min(sourceWidth - 1, x));
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(sourceHeight - 1, (y + 0.5) * sourceHeight / height - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(sourceHeight - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = (x + 0.5) * sourceWidth / width - 0.5;
      const nearest = source[Math.round(sy) * sourceWidth + sourceX(Math.round(sx))]!;
      const target = y * width + x;
      result[target] = nearest;
      if (!interpolateTerrain || nearest < 0) continue;
      const x0 = Math.floor(sx), fx = sx - x0;
      const a = source[y0 * sourceWidth + sourceX(x0)]!;
      const b = source[y0 * sourceWidth + sourceX(x0 + 1)]!;
      const c = source[y1 * sourceWidth + sourceX(x0)]!;
      const d = source[y1 * sourceWidth + sourceX(x0 + 1)]!;
      
      if (a < 0 || b < 0 || c < 0 || d < 0) continue;
      const seaCoverage = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
      result[target] = seaCoverage === 0.5 ? nearest
        : seaCoverage > 0.5 ? SEA_TERRAIN_SOURCE : LAND_TERRAIN_SOURCE;
    }
  }
  return result;
}

function terrainIdsFromSources(
  source: { ids: Int32Array; palette: Rgb[] },
  sourceWidth: number,
  sourceHeight: number,
  options: ImageImportOptions,
  width: number,
  height: number,
  wrapX: boolean
): Int32Array {
  const terrain = buildTerrainMask(source.ids, source.palette, sourceWidth, sourceHeight, wrapX, options.terrainColorMode);
  const cleaned = cleanupTerrainComponents(
    denoiseRegionIds(terrain, sourceWidth, sourceHeight, wrapX, options.colorTolerance ?? 18),
    sourceWidth,
    sourceHeight,
    wrapX,
    options.targetAreaCount,
    Math.max(1, Math.ceil((options.minComponentCells ?? 2) * sourceWidth * sourceHeight / (width * height)))
  );
  return projectSourceIds(cleaned, sourceWidth, sourceHeight, width, height, wrapX, true);
}

function terrainIdsFromImage(
  image: ImageData,
  options: ImageImportOptions,
  width: number,
  height: number,
  wrapX: boolean,
  threshold: number
): Int32Array {
  const sourceWidth = Math.min(image.width, width), sourceHeight = Math.min(image.height, height);
  const colors = sampleGridColors(image, sourceWidth, sourceHeight, true);
  const source = buildSourceIds(colors, { ...options, mode: "smart" }, threshold);
  return terrainIdsFromSources(source, sourceWidth, sourceHeight, options, width, height, wrapX);
}

function cleanupTerrainComponents(
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  targetAreaCount: number | undefined,
  minimumCells: number
): Int32Array {
  const targetMinimum = isDenseAreaTarget(targetAreaCount)
    ? targetRelativeMinimumComponentCells(
        terrainIds.length,
        targetAreaCount,
        minimumCells,
        DENSE_TERRAIN_COMPONENT_RATIO
      )
    : minimumCells;
  const maximumLineCells = Math.max(
    targetMinimum,
    Math.floor(terrainIds.length * MAXIMUM_TERRAIN_LINE_COMPONENT_RATIO)
  );
  return mergeSmallRegionComponents(
    terrainIds,
    width,
    height,
    wrapX,
    targetMinimum,
    undefined,
    undefined,
    (profile) => !profile.crossesHorizontalSeam
      && profile.size <= maximumLineCells
      && (profile.aspect >= MINIMUM_TERRAIN_LINE_ASPECT
        || profile.fill <= MAXIMUM_TERRAIN_FRAME_FILL)
  );
}

function assertTerrainCoverage(terrainIds: Int32Array): void {
  const coverage = terrainCoverage(terrainIds);
  const minimumTerrainCells = Math.max(1, Math.ceil(coverage.valid * 0.01));
  if (coverage.land < minimumTerrainCells || coverage.sea < minimumTerrainCells) {
    throw new Error(t("error.imageTerrainContrast"));
  }
}

function splitMaskSourcesByTerrain(sourceIds: Int32Array, terrainIds: Int32Array): Int32Array {
  const result = new Int32Array(sourceIds.length);
  result.fill(-1);
  for (let index = 0; index < sourceIds.length; index += 1) {
    const source = sourceIds[index] ?? -1;
    if (source < 0) continue;
    const terrain = terrainIds[index] === SEA_TERRAIN_SOURCE ? SEA_TERRAIN_SOURCE : LAND_TERRAIN_SOURCE;
    result[index] = source * 2 + terrain;
  }
  return result;
}

function terrainByArea(areaIds: Int16Array, terrainIds: Int32Array, areaCount: number): Int8Array {
  const landCells = new Uint32Array(areaCount);
  const seaCells = new Uint32Array(areaCount);
  for (let index = 0; index < areaIds.length; index += 1) {
    const areaId = areaIds[index] ?? -1;
    if (areaId < 0) continue;
    if (terrainIds[index] === SEA_TERRAIN_SOURCE) seaCells[areaId] = (seaCells[areaId] ?? 0) + 1;
    else landCells[areaId] = (landCells[areaId] ?? 0) + 1;
  }
  const result = new Int8Array(areaCount);
  for (let areaId = 0; areaId < areaCount; areaId += 1) {
    result[areaId] = seaCells[areaId]! > landCells[areaId]! ? SEA_TERRAIN_SOURCE : LAND_TERRAIN_SOURCE;
  }
  return result;
}

export function imageDataToMap(
  image: ImageData,
  options: ImageImportOptions,
  terrainImage?: ImageData,
  onProgress?: (progress: ImageImportProgress) => void
): ImageImportResult {
  if (options.mode === "smart" && options.strictSourceRegions === true) {
    return strictImageDataToMap(image, options, onProgress);
  }
  onProgress?.({ stage: "sampling" });
  const requestedSize = resolveMapSize(image, options);
  const dimensions = normalizeMapDimensions(requestedSize.width, requestedSize.height);
  const wrapX = options.wrapX ?? true;
  const grid = { width: dimensions.width / NATIVE_GRID_SIZE, height: dimensions.height / NATIVE_GRID_SIZE };
  const shouldSubdivide = options.subdivideAreas !== false;
  const shouldReuseExistingAreas = shouldSubdivide && options.reuseExistingAreas !== false;
  const colors = sampleGridColors(image, grid.width, grid.height, options.mode === "smart");
  const threshold = options.transparentThreshold ?? 24;
  
  let lineArt = options.mode === 'smart' && options.terrainColorMode !== 'dark-land'
    && grid.width >= image.width && grid.height >= image.height
    ? detectLineArtRegions(image, undefined, grid.width, grid.height, wrapX, threshold, options.colorTolerance ?? 18)
    : null;
  const featureColors = shouldReuseExistingAreas && !lineArt
    ? sampleGridFeatureColors(image, grid.width, grid.height, colors) : colors;
  
  const analysisWidth = options.mode === "smart" ? Math.min(image.width, grid.width) : grid.width;
  const analysisHeight = options.mode === "smart" ? Math.min(image.height, grid.height) : grid.height;
  const analysisColors = analysisWidth === grid.width && analysisHeight === grid.height
    ? colors : sampleGridColors(image, analysisWidth, analysisHeight, true);
  const source = lineArt ? null : buildSourceIds(analysisColors, options, threshold);
  const sourceIds = lineArt?.sources ?? projectSourceIds(source!.ids, analysisWidth, analysisHeight, grid.width, grid.height, wrapX);
  const minimumCells = Math.max(1, Math.floor(options.minComponentCells ?? 2));
  let terrainIds: Int32Array | undefined;
  let regionSourceIds: Int32Array;
  let reusedExistingAreas = false;
  if (options.mode === "smart") {
    onProgress?.({ stage: "terrain" });
    lineArt ??= options.terrainColorMode === "dark-land" ? null : detectLineArtRegions(
      image, sourceIds, grid.width, grid.height, wrapX, threshold, options.colorTolerance ?? 18
    );
    terrainIds = lineArt?.terrainIds ?? terrainIdsFromSources(
      source!, analysisWidth, analysisHeight, options, grid.width, grid.height, wrapX
    );
    assertTerrainCoverage(terrainIds);
    onProgress?.({ stage: "regions" });
    const highResolutionSources = shouldReuseExistingAreas && !lineArt
      ? detectHighResolutionRegionSources(
          image,
          terrainIds,
          grid.width,
          grid.height,
          wrapX,
          threshold,
          options.colorTolerance ?? 18
        )
      : null;
    const boundaryLineStrengths = shouldReuseExistingAreas && !lineArt
      ? buildBoundaryLineStrengths(
          featureColors,
          terrainIds,
          grid.width,
          grid.height,
          wrapX,
          threshold,
          options.colorTolerance ?? 18
        )
      : undefined;
    const detected = shouldReuseExistingAreas
      ? lineArt?.sources ?? detectExistingRegionSources(
          featureColors,
          terrainIds,
          grid.width,
          grid.height,
          wrapX,
          threshold,
          options.colorTolerance ?? 18,
          options.targetAreaCount,
          boundaryLineStrengths,
          highResolutionSources ?? undefined
        )
      : null;
    reusedExistingAreas = detected !== null;
    
    
    regionSourceIds = detected === null ? terrainIds : mergeSmallRegionComponents(
      detected, grid.width, grid.height, wrapX,
      Math.max(minimumCells, Math.ceil(MINIMUM_SOURCE_REGION_PIXELS * grid.width * grid.height / (image.width * image.height))),
      terrainIds
    );
  } else {
    onProgress?.({ stage: "regions" });
    const tolerance = options.colorTolerance ?? 0;
    const denoised = denoiseRegionIds(sourceIds, grid.width, grid.height, wrapX, tolerance);
    const cleaned = mergeSmallRegionComponents(
      denoised,
      grid.width,
      grid.height,
      wrapX,
      minimumCells
    );
    if (terrainImage) {
      terrainIds = terrainIdsFromImage(
        terrainImage,
        options,
        grid.width,
        grid.height,
        wrapX,
        threshold
      );
      assertTerrainCoverage(terrainIds);
      regionSourceIds = splitMaskSourcesByTerrain(cleaned, terrainIds);
    } else regionSourceIds = cleaned;
  }
  const mergePriority = options.mode === "smart" || terrainIds
    ? options.areaLimitMergePriority ?? "sea"
    : undefined;
  onProgress?.({ stage: "capacity" });
  const capacity = reusedExistingAreas ? null : fitComponentsToCapacity(
    regionSourceIds,
    colors,
    grid.width,
    grid.height,
    wrapX,
    -1,
    options.mode === "mask" ? 1 : minimumCells,
    MAX_NATIVE_AREA_ID + 1,
    mergePriority,
    terrainIds
  );
  const components = capacity?.components
    ?? connectedComponents(regionSourceIds, colors, grid.width, grid.height, wrapX, -1);
  if (reusedExistingAreas && components.length > MAX_NATIVE_AREA_ID + 1) {
    throw new Error(t("error.imageShapeCapacity"));
  }
  const requestedAreaCount = options.mode === "smart" && options.targetAreaCount !== undefined
    ? Math.min(MAX_NATIVE_AREA_ID + 1, Math.max(1, Math.round(options.targetAreaCount)))
    : Math.min(MAX_NATIVE_AREA_ID + 1, components.length);
  const groupingLimit = options.mode !== "smart"
    ? MAX_NATIVE_AREA_ID + 1
    : shouldSubdivide ? Math.max(requestedAreaCount, reusedExistingAreas ? components.length : 0) : 2;
  if (components.length > groupingLimit && !terrainIds) throw new Error(t("error.areaCapacity"));
  let partition: RegionPartition;
  onProgress?.({ stage: "partition" });
  if (options.mode === "smart" && !shouldSubdivide) {
    partition = groupTerrainComponents(
      components,
      sourceIds.length,
      grid.width,
      grid.height,
      wrapX,
      Math.min(2, components.length),
      terrainIds!,
      "sea"
    );
  } else if (options.mode === "smart" && options.landAreaCountRatio !== undefined) {
    partition = partitionTerrainComponents(
      components,
      sourceIds.length,
      grid.width,
      grid.height,
      wrapX,
      requestedAreaCount,
      options.landAreaCountRatio,
      terrainIds,
      undefined,
      true,
      reusedExistingAreas
    );
  } else if (components.length > groupingLimit) {
    partition = groupTerrainComponents(
      components,
      sourceIds.length,
      grid.width,
      grid.height,
      wrapX,
      groupingLimit,
      terrainIds!,
      options.areaLimitMergePriority ?? "sea",
      options.mode === "smart" ? options.landAreaCountRatio : undefined
    );
  } else if (options.mode === "smart" && reusedExistingAreas) {
    partition = partitionComponents(
      components,
      sourceIds.length,
      grid.width,
      grid.height,
      wrapX,
      groupingLimit,
      undefined,
      0,
      terrainIds
    );
  } else {
    partition = partitionComponents(
      components,
      sourceIds.length,
      grid.width,
      grid.height,
      wrapX,
      requestedAreaCount,
      undefined,
      options.mode === "smart" && shouldSubdivide && terrainIds ? 0 : undefined,
      terrainIds
    );
  }

  let sizeSummary: ReturnType<typeof finalizeTerrainPartitionSizes> | undefined;
  if (options.mode === "smart" && shouldSubdivide && terrainIds) {
    onProgress?.({ stage: "compaction" });
    if (!partition.terrainAreaCounts) splitOversizedTerrainAreas(partition, terrainIds, grid.width, grid.height, wrapX);
    compactTerrainPartitionShapes(
      partition,
      terrainIds,
      grid.width,
      grid.height,
      wrapX,
      undefined,
      reusedExistingAreas ? components : undefined,
      onProgress ? (completed, total) => onProgress({ stage: "compaction", completed, total }) : undefined
    );
    sizeSummary = finalizeTerrainPartitionSizes(
      partition, terrainIds, grid.width, grid.height, wrapX, reusedExistingAreas ? components : undefined
    );
  }
  onProgress?.({ stage: "geometry" });
  const map = createMapDocument(options.mapId, options.name, dimensions.width, dimensions.height, partition.areaIds);
  map.wrapX = wrapX;
  recomputeAreaGeometry(map);
  const resolvedTerrain = terrainIds
    ? terrainByArea(partition.areaIds, terrainIds, partition.sources.length)
    : null;
  for (let id = 0; id < partition.sources.length; id += 1) {
    const area = map.areas[id];
    if (!area) continue;
    const componentColor = partition.colors[id]!;
    const terrainSource = resolvedTerrain?.[id];
    area.terrain = terrainSource === SEA_TERRAIN_SOURCE ? "sea" : "land";
    if (options.mode === "smart" || resolvedTerrain) {
      area.color = area.terrain === "sea" ? map.style.oceanColor : map.style.landColor;
      area.usesGlobalColor = true;
    } else area.color = rgbToHex(componentColor);
  }

  if (!sizeSummary) repairDisconnectedMapAreas(map);
  placeAreaArmyAnchors(map, new Set(Object.keys(map.areas).map(Number)));
  let discarded = 0;
  for (let index = 0; index < sourceIds.length; index += 1) {
    if (sourceIds[index]! >= 0 && map.areaIds[index]! < 0) discarded += 1;
  }
  const detectedAreas = Object.keys(map.areas).length;
  const warnings: string[] = [];
  if (sizeSummary && detectedAreas < requestedAreaCount) {
    warnings.push(t("warning.imageAreaSizeTarget", { target: requestedAreaCount, actual: detectedAreas }));
  }
  if (sizeSummary && !reusedExistingAreas && detectedAreas > requestedAreaCount) {
    warnings.push(t("warning.imageAreaSizeSplit", { target: requestedAreaCount, actual: detectedAreas }));
  }
  if (sizeSummary && options.landAreaCountRatio !== undefined && detectedAreas > 0) {
    const landCount = Object.values(map.areas).filter(area => area.terrain === "land").length;
    if (Math.abs(landCount - detectedAreas * options.landAreaCountRatio / 100) > 1) {
      warnings.push(t("warning.imageAreaDensityAdjusted", {
        land: landCount, sea: detectedAreas - landCount,
        landRatio: options.landAreaCountRatio, seaRatio: 100 - options.landAreaCountRatio
      }));
    }
  }
  if (sizeSummary?.constrainedSmallAreas) {
    warnings.push(t("warning.imageConstrainedSmallAreas", { count: sizeSummary.constrainedSmallAreas }));
  }
  if (lineArt) {
    warnings.push(t("warning.imageLineArtTerrain"));
    if (shouldReuseExistingAreas && lineArt.unrepresentedRegions > 0) {
      warnings.push(t("warning.imageSourceShapesBelowResolution", { count: lineArt.unrepresentedRegions }));
    }
  }
  if (options.mode === "smart" && shouldReuseExistingAreas) {
    if (!reusedExistingAreas) warnings.push(t("warning.imageExistingAreasNotDetected", { actual: detectedAreas }));
    else if (detectedAreas > requestedAreaCount) {
      warnings.push(t("warning.imageExistingShapesPrioritized", { target: requestedAreaCount, actual: detectedAreas }));
    } else if (detectedAreas > components.length) {
      warnings.push(t("warning.imageExistingAreasExpanded", { source: components.length, actual: detectedAreas }));
    } else warnings.push(t("warning.imageExistingAreasReused", { actual: detectedAreas }));
  }
  if (discarded > 0) warnings.push(t("warning.imageDiscarded", { count: discarded }));
  return { map, warnings, detectedAreas };
}
