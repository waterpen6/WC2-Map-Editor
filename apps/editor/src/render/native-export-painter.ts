import { areaVisualTerrain, PackedRTree, type MapDocument } from "@wc2/domain";
import type { RuntimeMapPainter } from "@wc2/runtime-assets";
import { createAreaFillPathFactory, createPathFromPolylines, createTerrainClipPaths,
  createTerrainCoastlinePolylines, nativeTerrainClipPaths } from "@wc2/render-primitives";
import { createBoundaryInstanceGeometry, createTerrainCoastlineInstanceGeometry, createBoundaryPath,
  type PreparedBoundaryGeometry } from "./boundary-instance-geometry";
import { boundaryFieldDimensions, createBoundaryDistanceFields } from "./boundary-distance-field";
import { GpuBoundaryVectorPass } from "./gpu-boundary-vector-pass";
import { MapLayerCache } from "./map-layer-cache";
import { ExportTerrainCache } from "./export-terrain-cache";
import { ExportBoundaryCache } from "./export-boundary-cache";

export async function createNativeExportPainter(
  map: MapDocument, retained?: PreparedBoundaryGeometry
): Promise<RuntimeMapPainter & { dispose(): void }> {
  const images: HTMLImageElement[] = [];
  const cache = new MapLayerCache();
  const colorAreas = new PackedRTree(Object.values(map.areas)
    .filter(area => areaVisualTerrain(area) === "land" && !area.usesGlobalColor)
    .map(area => ({ bounds: area.bounds, value: area })));
  const canvas = document.createElement("canvas");
  let boundaryCache: ExportBoundaryCache | null = null;
  let pass: GpuBoundaryVectorPass | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let terrainCache: ExportTerrainCache | null = null;
  const dispose = (): void => {
    cache.invalidate();
    terrainCache?.dispose();
    pass?.dispose();
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    canvas.width = canvas.height = 0;
    boundaryCache?.release();
    for (const image of images) image.src = "";
  };
  try {
    const load = async (source: string | undefined): Promise<HTMLImageElement | null> => {
      if (!source) return null;
      const image = new Image();
      images.push(image);
      image.src = source;
      await image.decode();
      return image;
    };
    const paper = await load(map.areaTexture?.dataUrl);
    const ocean = await load(map.oceanTexture?.dataUrl);
    const geometry = retained?.geometry ?? createBoundaryInstanceGeometry(map);
    const terrainCoastline = retained?.terrainCoastline ?? createTerrainCoastlinePolylines(map, 2);
    const terrainCoast = retained?.terrainCoast ?? createTerrainCoastlineInstanceGeometry(map, terrainCoastline);
    
    
    const terrainPaths = nativeTerrainClipPaths(map)
      ?? createTerrainClipPaths(map, createPathFromPolylines(terrainCoastline));
    const areaFillPath = createAreaFillPathFactory(map, geometry.coastline);
    const fieldDimensions = boundaryFieldDimensions(map);
    const reusableFields = retained?.fields && Object.values(retained.fields).every(field =>
      field.width === fieldDimensions.width && field.height === fieldDimensions.height) ? retained.fields : null;
    const fields = map.layers.borders ? reusableFields ?? createBoundaryDistanceFields(map, geometry, terrainCoast) : null;
    const prepared = { mapUid: map.uid, revision: 0, geometry, terrainCoast, fields };
    const paths = { coast: createBoundaryPath(geometry.coast), land: createBoundaryPath(geometry.land), sea: createBoundaryPath(geometry.sea) };
    if (map.layers.borders) {
      gl = canvas.getContext("webgl2", { alpha: true, antialias: false, premultipliedAlpha: true });
      if (!gl) throw new Error("Native export requires WebGL2 for the editor's boundary renderer");
      pass = new GpuBoundaryVectorPass(gl);
      pass.setGeometry(geometry, map.width, map.height);
      pass.setTerrainCoast(terrainCoast);
      pass.setCoastField(fields?.coast ?? null);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      boundaryCache = new ExportBoundaryCache(map, canvas, gl, pass);
    }
    const paintTerrain = (context: CanvasRenderingContext2D, bounds: Parameters<RuntimeMapPainter["terrain"]>[1]): void => {
      context.save();
      context.translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
      try {
        const ready = cache.drawTerrain(context, map, 0, 0, 0, false, false, 0, 0, null,
          false, paper, ocean, bounds.pixelRatio ?? 1, bounds, prepared, false);
        if (!ready) throw new Error("Editor terrain was not ready for native export");
        cache.drawAreaColors(context, map, 0, 0, bounds, prepared, false,
          colorAreas.search(bounds).sort((left, right) => left.id - right.id));
      } finally {
        context.restore();
      }
    };
    terrainCache = new ExportTerrainCache(map, paintTerrain);
    let cacheBudget = 0;
    return {
      terrainPaths,
      areaFillPath,
      releaseMemory() {
        terrainCache!.dispose(); cache.invalidate();
        boundaryCache?.release();
      },
      setCacheBudget(bytes) {
        cacheBudget = bytes;
        boundaryCache?.setBudget(bytes);
        terrainCache!.setBudget(Math.max(0, bytes - (boundaryCache?.bytes ?? 0)));
      },
      releaseBoundaryCache() { boundaryCache?.release(); terrainCache!.setBudget(cacheBudget); },
      cacheStats() { return { bytes: terrainCache!.bytes, hits: terrainCache!.hits, misses: terrainCache!.misses }; },
      areaTerrain(context, bounds) {
        if (!terrainCache!.draw(context, bounds)) paintTerrain(context, bounds);
      },
      areaSprite(context, bounds) {
        if (bounds.x < 0 || bounds.y < 0 || bounds.x + bounds.width > map.width
          || bounds.y + bounds.height > map.height || !/^#[\da-f]{6}$/i.test(map.style.oceanColor)) return false;
        return terrainCache!.draw(context, bounds);
      },
      boundaryPaths(bounds) {
        const transform = new DOMMatrix().translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
        const translated = { coast: new Path2D(), land: new Path2D(), sea: new Path2D() };
        for (const kind of ["coast", "land", "sea"] as const) translated[kind].addPath(paths[kind], transform);
        return translated;
      },
      terrain: paintTerrain,
      boundaries(context, bounds) {
        if (!boundaryCache) throw new Error("Editor boundaries were not ready for native export");
        boundaryCache.draw(context, bounds);
        terrainCache!.setBudget(Math.max(0, cacheBudget - boundaryCache.bytes));
      },
      dispose
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
