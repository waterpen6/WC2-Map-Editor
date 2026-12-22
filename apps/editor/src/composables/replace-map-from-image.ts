import type { AreaLimitMergePriority, ImageImportMode, ImageImportOptions, ImageImportResult } from "@wc2/image-import";
import {
  MAX_NATIVE_AREA_ID,
  NATIVE_GRID_SIZE,
  createDefaultVisualLayers,
  mapContentLayer,
  normalizeMapDimensions,
  type MapDocument,
  type MapSizePreset,
  type TerrainColorMode
} from "@wc2/domain";
import { message, t, type MessageDescriptor } from "@wc2/i18n";
import { fileToImageData, imageDataToPngAsset } from "./files";
import { importImageInWorker } from "./image-import-client";
import { DEFAULT_GENERATED_MAP_STYLE } from "./default-map-textures";
import type { ImageImportPreviewSession } from "./image-import-preview-session";
import { memoryBudget, refreshMemoryBudget } from "@/services/memory-budget";
import { requestRenderMemoryRelease, requestRenderMemoryRestore } from "@/services/app-memory-pressure";
import { STREAM_IMAGE_PIXELS } from '../services/png-stream';
import { assertSafeImageFile } from './image-file-policy';
import { generateLargePngMap, largePreviewInput } from './large-image-import';
import { materializeImagePreview } from './materialize-image-preview';


export function resolveImageImportSourceSampling(
  source: Readonly<{ width: number; height: number }>,
  recognition: Readonly<{ width: number; height: number }>,
  preserveSourceGrid: boolean
): { width: number; height: number; interpolation: "nearest" } {
  if (!preserveSourceGrid) {
    return {
      width: recognition.width,
      height: recognition.height,
      interpolation: "nearest"
    };
  }
  const budget = memoryBudget();
  const maximumCells = Math.max(
    recognition.width * recognition.height * budget.sourceDetailScale ** 2,
    budget.sourceRecognitionPixels
  );
  const sourceCells = source.width * source.height;
  if (sourceCells <= maximumCells) {
    return {
      width: source.width,
      height: source.height,
      interpolation: "nearest"
    };
  }
  const scale = Math.sqrt(maximumCells / sourceCells);
  return {
    width: Math.max(1, Math.floor(source.width * scale)),
    height: Math.max(1, Math.floor(source.height * scale)),
    interpolation: "nearest"
  };
}

export interface ImageReplacementOptions {
  mode: ImageImportMode;
  terrainColorMode?: TerrainColorMode;
  clusterCount?: number;
  minComponentCells?: number;
  colorTolerance?: number;
  maskFile?: File | undefined;
  useAsBackground?: boolean;
  sizePreset?: MapSizePreset;
  useSourceSize?: boolean;
  outputSize?: Pick<MapDocument, "width" | "height" | "gridSize">;
  targetAreaCount?: number;
  landAreaCountRatio?: number;
  areaLimitMergePriority?: AreaLimitMergePriority;
  subdivideAreas?: boolean;
  reuseExistingAreas?: boolean;
  strictSourceRegions?: boolean;
  strictSubdivision?: boolean;
  strictMinRegionPixels?: number;
  topologyOnly?: boolean;
  signal?: AbortSignal;
  onProgress?: (detail: MessageDescriptor, percent?: number | null) => void;
}

export interface PreparedImagePreview {
  result: ImageImportResult;
  dispose(): void;
}

 
export async function previewMapFromImage(
  sourceFile: File,
  current: MapDocument,
  options: ImageReplacementOptions,
  session?: ImageImportPreviewSession
): Promise<PreparedImagePreview> {
  const ownedUrls: string[] = [];
  const dispose = () => { for (const url of ownedUrls) URL.revokeObjectURL(url); };
  try {
    await refreshMemoryBudget();
    const result = await prepareMapFromImage(sourceFile, current, options, ownedUrls, session, true);
    return { result, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function replaceMapFromImage(
  sourceFile: File,
  current: MapDocument,
  options: ImageReplacementOptions
): Promise<ImageImportResult> {
  const ownedUrls: string[] = [];
  requestRenderMemoryRelease();
  try {
    await refreshMemoryBudget();
    return await prepareMapFromImage(sourceFile, current, options, ownedUrls);
  } catch (error) {
    for (const url of ownedUrls) URL.revokeObjectURL(url);
    throw error;
  } finally {
    requestRenderMemoryRestore();
  }
}

async function prepareMapFromImage(
  sourceFile: File,
  current: MapDocument,
  options: ImageReplacementOptions,
  ownedUrls: string[],
  session?: ImageImportPreviewSession,
  compactPreview = false
): Promise<ImageImportResult> {
  throwIfAborted(options.signal);
  if (options.mode === 'smart' && !options.maskFile && window.wc2Desktop?.decodeImagePixels) {
    const dimensions = await assertSafeImageFile(sourceFile);
    if (dimensions && dimensions.width * dimensions.height > STREAM_IMAGE_PIXELS) {
      const input = await largePreviewInput(sourceFile, options.signal);
      if (input) {
        const result = await generateLargePngMap(sourceFile, dimensions, current, options, ownedUrls, input);
        if (!compactPreview) await materializeImagePreview(result.map);
        return result;
      }
    }
  }
  const preserveSourceGrid = options.mode === "smart";
  const strictSourceRegions = preserveSourceGrid && options.strictSourceRegions === true;
  const sizePreset = options.useSourceSize ? undefined : options.sizePreset;
  const outputSize = options.useSourceSize ? undefined : options.outputSize;
  const recognitionSize = sizePreset
    ? { width: sizePreset.gridWidth, height: sizePreset.gridHeight }
    : outputSize
      ? {
          width: Math.floor(outputSize.width / outputSize.gridSize),
          height: Math.floor(outputSize.height / outputSize.gridSize)
        }
      : null;
  let sourceResolutionReduced = false;
  const sourceSampling = strictSourceRegions || options.useSourceSize
    ? (source: Readonly<{ width: number; height: number }>) => ({ ...source, interpolation: "nearest" as const })
    : recognitionSize
    ? (source: Readonly<{ width: number; height: number }>) => {
        const sampling = resolveImageImportSourceSampling(source, recognitionSize, preserveSourceGrid);
        sourceResolutionReduced = sampling.width < source.width || sampling.height < source.height;
        return sampling;
      }
    : undefined;
  options.onProgress?.(message("operation.readingImage"));
  const samplingKey = strictSourceRegions || options.useSourceSize ? "original" : JSON.stringify([options.mode, recognitionSize,
    memoryBudget().sourceDetailScale, memoryBudget().sourceRecognitionPixels]);
  const source = session ? await session.readFile("source", sourceFile, samplingKey, sourceSampling)
    : await fileToImageData(sourceFile, sourceSampling, options.signal);
  ownedUrls.push(source.dataUrl);
  throwIfAborted(options.signal);
  if (options.mode === "mask" && !options.maskFile) throw new Error(t("error.maskRequiredExact"));
  const decoded = options.maskFile
    ? await (session ? session.readFile.bind(session, "mask", options.maskFile, `${source.imageData.width}:${source.imageData.height}`)
      : (sampling: Parameters<typeof fileToImageData>[1]) => fileToImageData(options.maskFile!, sampling, options.signal))({
        width: source.imageData.width,
        height: source.imageData.height,
        interpolation: "nearest"
      })
    : source;
  if (decoded !== source) ownedUrls.push(decoded.dataUrl);
  throwIfAborted(options.signal);
  if (!options.topologyOnly) options.onProgress?.(message("operation.preparingImageAssets"));
  const png = session ? session.png.bind(session) : (image: ImageData) => imageDataToPngAsset(image, options.signal);
  const fittedMaskAsset = options.maskFile && !options.topologyOnly
    ? await png(decoded.imageData) : undefined;
  if (fittedMaskAsset) ownedUrls.push(fittedMaskAsset.dataUrl);
  if (options.maskFile) URL.revokeObjectURL(decoded.dataUrl);
  const reuseEncodedSource = options.mode === 'smart'
    && source.imageData.width * source.imageData.height > STREAM_IMAGE_PIXELS
    && source.original?.width === source.imageData.width && source.original.height === source.imageData.height;
  const sourceMime = sourceFile.type || (/\.jpe?g$/i.test(sourceFile.name) ? 'image/jpeg'
    : /\.webp$/i.test(sourceFile.name) ? 'image/webp' : 'image/png');
  const sourceGridMime = reuseEncodedSource ? sourceMime : 'image/png';
  const sourceGridExtension = sourceGridMime === 'image/jpeg' ? 'jpg' : sourceGridMime === 'image/webp' ? 'webp' : 'png';
  const sourceColorGridAsset = options.topologyOnly ? undefined : reuseEncodedSource
    ? { blob: source.blob, dataUrl: URL.createObjectURL(source.blob) }
    : await png(options.mode === "mask" ? source.imageData : decoded.imageData);
  if (sourceColorGridAsset) ownedUrls.push(sourceColorGridAsset.dataUrl);
  throwIfAborted(options.signal);
  const landAreaCountRatio = options.mode === "smart" && options.landAreaCountRatio !== undefined
    ? Math.max(1, Math.min(99, options.landAreaCountRatio))
    : undefined;
  const areaLimitMergePriority = options.areaLimitMergePriority ?? "sea";
  const colorTolerance = options.colorTolerance ?? (options.mode === "mask" ? 32 : 18);
  const minimumCells = options.minComponentCells ?? (options.mode === "mask" ? 5 : 2);
  const subdivideAreas = options.subdivideAreas !== false;
  const reuseExistingAreas = options.reuseExistingAreas === true;
  const targetAreaCount = options.mode !== "smart"
    ? options.targetAreaCount
    : sizePreset
      ? Math.max(sizePreset.minAreaCount, Math.min(
          sizePreset.maxAreaCount,
          Math.round(options.targetAreaCount ?? sizePreset.targetAreaCount)
        ))
      : options.targetAreaCount === undefined
        ? undefined
        : Math.max(1, Math.min(MAX_NATIVE_AREA_ID + 1, Math.round(options.targetAreaCount)));

  const outputOptions: Pick<ImageImportOptions, 'mapWidth' | 'mapHeight' | 'targetAreaCount'> = (strictSourceRegions || options.useSourceSize) && !outputSize && !sizePreset
    ? { mapWidth: decoded.imageData.width * NATIVE_GRID_SIZE, mapHeight: decoded.imageData.height * NATIVE_GRID_SIZE }
    : sizePreset
    ? {
        mapWidth: sizePreset.width,
        mapHeight: sizePreset.height,
        ...(options.mode === "smart" && targetAreaCount !== undefined ? { targetAreaCount } : {})
      }
    : outputSize
      ? {
          mapWidth: outputSize.width,
          mapHeight: outputSize.height,
          ...(options.mode === "smart" && targetAreaCount !== undefined ? { targetAreaCount } : {})
        }
      : {};
  if (outputOptions.mapWidth !== undefined && outputOptions.mapHeight !== undefined) {
    const dimensions = normalizeMapDimensions(outputOptions.mapWidth, outputOptions.mapHeight);
    outputOptions.mapWidth = dimensions.width;
    outputOptions.mapHeight = dimensions.height;
  }
  const generate = session ? session.run.bind(session) : importImageInWorker;
  const result = await generate(decoded.imageData, {
    mapId: current.mapId,
    name: current.name,
    mode: options.mode,
    terrainColorMode: options.terrainColorMode ?? "light-land",
    clusterCount: options.clusterCount ?? 24,
    minComponentCells: minimumCells,
    colorTolerance,
    wrapX: current.wrapX,
    ...(landAreaCountRatio === undefined ? {} : { landAreaCountRatio }),
    areaLimitMergePriority,
    subdivideAreas,
    reuseExistingAreas,
    strictSourceRegions,
    strictSubdivision: options.strictSubdivision === true,
    strictMinRegionPixels: options.strictMinRegionPixels ?? 16,
    ...(options.mode === 'smart' && targetAreaCount !== undefined ? { targetAreaCount } : {}),
    ...outputOptions
  }, options.mode === "mask" ? source.imageData : undefined, options.signal, options.onProgress);
  if (preserveSourceGrid && reuseExistingAreas && sourceResolutionReduced) {
    result.warnings.push(t("warning.imageSourceResolutionReduced"));
  }
  if (options.topologyOnly) {
    URL.revokeObjectURL(source.dataUrl);
    return result;
  }
  result.map.uid = current.uid;
  result.map.style = options.mode === "smart" ? { ...DEFAULT_GENERATED_MAP_STYLE } : { ...current.style };
  for (const area of Object.values(result.map.areas)) {
    if (area.usesGlobalColor) area.color = area.terrain === "sea"
      ? result.map.style.oceanColor
      : result.map.style.landColor;
  }
  result.map.layers = { ...current.layers };
  result.map.layers.background = true;
  if (current.areaTexture) result.map.areaTexture = structuredClone(current.areaTexture);
  if (current.oceanTexture) result.map.oceanTexture = structuredClone(current.oceanTexture);
  result.map.annotationAssets = structuredClone(current.annotationAssets);
  const sourceVisible = options.mode === "smart" ? false : options.useAsBackground !== false;
  const retainSource = options.mode === "smart" || options.useAsBackground !== false;
  const sourceAsset = retainSource
    ? {
      name: sourceFile.name,
      mimeType: sourceMime,
      dataUrl: source.dataUrl,
      blob: source.blob
    }
    : undefined;
  const generatedGeometry = mapContentLayer(result.map);
  result.map.visualLayers = createDefaultVisualLayers(result.map.uid, sourceAsset, sourceVisible).map(layer =>
    layer.kind === 'map' && generatedGeometry
      ? { ...layer, vectorBoundaries: generatedGeometry.vectorBoundaries, vectorAreaShapes: generatedGeometry.vectorAreaShapes,
          ...(generatedGeometry.sourceCoastVersion===undefined?{}:{sourceCoastVersion:generatedGeometry.sourceCoastVersion}) }
      : layer);
  if (sourceAsset) result.map.background = { ...sourceAsset };
  else {
    delete result.map.background;
    URL.revokeObjectURL(source.dataUrl);
  }
  if (options.maskFile) {
    result.map.sourceMask = {
      name: `${options.maskFile.name.replace(/\.[^.]+$/, "")}-fitted.png`,
      mimeType: "image/png",
      ...fittedMaskAsset!
    };
  }
  result.map.sourceColorGrid = {
    name: options.mode === "mask"
      ? `${sourceFile.name.replace(/\.[^.]+$/, "")}-terrain-grid.png`
      : `${sourceFile.name.replace(/\.[^.]+$/, "")}-source-grid.${sourceGridExtension}`,
    mimeType: sourceGridMime,
    ...sourceColorGridAsset!
  };
  result.map.imageImport = {
    mode: options.mode,
    terrainColorMode: options.terrainColorMode ?? "light-land",
    clusterCount: options.clusterCount ?? 24,
    minComponentCells: minimumCells,
    colorTolerance,
    transparentThreshold: 24,
    ...(landAreaCountRatio === undefined ? {} : { landAreaCountRatio }),
    areaLimitMergePriority,
    subdivideAreas,
    reuseExistingAreas,
    ...(strictSourceRegions ? { strictSourceRegions: true, strictSubdivision: options.strictSubdivision === true, strictMinRegionPixels: options.strictMinRegionPixels ?? 16 } : {}),
    ...(options.mode === "smart" && targetAreaCount !== undefined ? { targetAreaCount } : {})
  };
  return result;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  throw error;
}
