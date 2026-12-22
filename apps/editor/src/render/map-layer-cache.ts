import {
  DEFAULT_AREA_EFFECTS,
  areaDisplayColor,
  areaVisualTerrain,
  isDefaultAreaEffects,
  type AreaEffectOverride,
  type MapDocument,
  type MapArea,
  type Rect
} from "@wc2/domain";
import { applyAreaEffectsToRaster, drawAreaColorFills } from "@wc2/render-primitives";
import { GpuAreaEffectsRenderer } from "./gpu-area-effects";
import { areaEffectRegion, createAreaEffectSource, type AreaEffectRegion } from "./area-effect-source";
import { CpuAreaEffectsRenderer } from "./cpu-area-effects";
import { memoryBudget } from "../services/memory-budget";
import { AreaVectorPathCache } from "./area-vector-path-cache";
import type { PreparedBoundaryGeometry } from "./boundary-instance-geometry";
import { TerrainClipCache } from "./terrain-clip-cache";
import { ViewportTerrainCompositor } from "./viewport-terrain-compositor";
import {
  createClippedTerrainCanvas,
  createTerrainTextureSources,
  drawLiveTerrainComposite,
  drawTerrainComposite,
  TERRAIN_TEXTURE_SCALES,
  terrainTextureRasterScale,
  type TerrainTextureLayer,
  type TerrainTextureScale
} from "./terrain-compositor";

interface CacheVersion {
  mapUid: string;
  geometry: number;
  appearance: number;
}

interface EffectVersion extends CacheVersion {
  terrain: number;
  effects: number;
  preview: number;
  resolution: number;
  interactive: boolean;
  region: AreaEffectRegion;
}

const TERRAIN_CACHE_SCALES = [0.25, 0.5, 1] as const;

function sameVersion(left: CacheVersion | null, right: CacheVersion): boolean {
  return Boolean(
    left &&
      left.mapUid === right.mapUid &&
      left.geometry === right.geometry &&
      left.appearance === right.appearance
  );
}

function createSolidTerrainCanvas(color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  if (context) {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
  }
  return canvas;
}

export class MapLayerCache {
  private terrain: HTMLCanvasElement[] = [];
  private terrainSource: HTMLCanvasElement | null = null;
  private terrainEffectSource: HTMLCanvasElement | null = null;
  private terrainEffectAreaIds: Int16Array | null = null;
  private effectSourceKey = "";
  private effectedTerrain: HTMLCanvasElement | null = null;
  private effectsPreviewCanvas: HTMLCanvasElement | null = null;
  private terrainVersion: CacheVersion | null = null;
  private effectVersion: EffectVersion | null = null;
  private textureSources = new Map<TerrainTextureScale, TerrainTextureLayer>();
  private textureSourceVersion = "";
  private oceanTextureSource: CanvasImageSource | null = null;
  private textureSource: CanvasImageSource | null = null;
  private signatureMapUid = "";
  private signatureAppearanceRevision = -1;
  private terrainSignature = "";
  private terrainAppearanceVersion = 0;
  private terrainMaskSignature = "";
  private terrainMaskVersion = 0;
  private terrainScale: typeof TERRAIN_CACHE_SCALES[number] | null = null;
  private readonly gpuEffects = new GpuAreaEffectsRenderer();
  private readonly cpuEffects = new CpuAreaEffectsRenderer();
  private effectRequest = 0;
  private pendingEffectVersion: EffectVersion | null = null;
  private effectFailure = "";
  private flatEffectColor: string | null = null;
  private effectBackend: "none" | "webgl2" | "cpu" = "none";
  private readonly terrainClips = new TerrainClipCache();
  private readonly compositor = new ViewportTerrainCompositor();
  private readonly areaPaths = new AreaVectorPathCache();
  private retainedMap: MapDocument | null = null;
  private retainedClips: ReturnType<TerrainClipCache["clips"]> | null = null;

  constructor(private readonly requestDraw?: () => void) {}

  drawTerrain(
    context: CanvasRenderingContext2D,
    map: MapDocument,
    geometryRevision: number,
    terrainRevision: number,
    appearanceRevision: number,
    appearanceInteractive: boolean,
    viewportInteractive: boolean,
    effectsRevision: number,
    effectPreviewRevision: number,
    effectOverride: AreaEffectOverride | null,
    effectsInteractive: boolean,
    paperTexture: CanvasImageSource | null,
    oceanTexture: CanvasImageSource | null,
    zoom: number,
    visible: Rect,
    boundaryGeometry: PreparedBoundaryGeometry | null,
    boundaryGeometryPending: boolean,
    dirty?: { mapUid: string; revision: number; bounds: Rect; rasterBounds?: Rect } | null
  ): boolean {
    const prepared = currentBoundaryGeometry(map, geometryRevision, boundaryGeometry);
    if (prepared) this.areaPaths.usePreparedLoops(map, geometryRevision, prepared.areaFillLoops, prepared.terrainCoastline,
      dirty?.mapUid === map.uid && dirty.revision === geometryRevision ? dirty : undefined);
    if (!prepared && boundaryGeometryPending) {
      this.drawCachedTerrain(context, map, zoom, visible, undefined, viewportInteractive);
      return false;
    }
    const appearance = this.resolveAppearanceVersions(map, appearanceRevision);
    const terrainVersion = { mapUid: map.uid, geometry: terrainRevision, appearance: appearance.terrain };
    const terrainResolution = viewportInteractive && this.terrainScale
      ? this.terrainScale
      : terrainScaleForZoom(map, zoom);
    const terrainChanged = !sameVersion(this.terrainVersion, terrainVersion) || this.terrainScale !== terrainResolution;
    const preparedClips = prepared?.terrainCoast
      ? this.terrainClips.clips(map, terrainRevision, prepared.terrainCoast)
      : null;
    if (terrainChanged && viewportInteractive) {
      this.drawCachedTerrain(context, map, zoom, visible, preparedClips ?? undefined, viewportInteractive);
      return false;
    }
    if (terrainChanged && !prepared?.terrainCoast) {
      this.drawCachedTerrain(context, map, zoom, visible, undefined, viewportInteractive);
      return false;
    }
    const clips = preparedClips ?? this.terrainClips.clips(map, terrainRevision, prepared?.terrainCoast);
    if (terrainChanged) {
      this.rebuildTerrain(map, terrainVersion, clips, terrainResolution);
    }
    const effectResolution = effectsInteractive ? 0.5 : 1;
    const effectVersion = {
      mapUid: map.uid,
      geometry: geometryRevision,
      appearance: appearance.terrain,
      terrain: terrainRevision,
      effects: effectsRevision,
      preview: effectPreviewRevision,
      resolution: effectResolution,
      interactive: effectsInteractive,
      region: areaEffectRegion(map, visible, zoom, this.requestDraw ? memoryBudget().previewScale : 1)
    };
    if (!sameEffectVersion(this.effectVersion, effectVersion) && !sameEffectVersion(this.pendingEffectVersion, effectVersion)) {
      
      
      if (this.effectBackend === "none" && !this.pendingEffectVersion && !this.effectFailure
        && sameEffectConfiguration(this.effectVersion, effectVersion)) {
        this.effectVersion = effectVersion;
      } else {
        this.rebuildEffects(map, effectVersion, effectOverride);
      }
    }
    if (this.terrain.length === 0 || !this.terrainSource) return false;
    const textureSourceVersion = [
      map.uid,
      map.width,
      map.height,
      map.wrapX,
      map.areaTexture?.textureSampling ?? "features",
      map.oceanTexture?.textureSampling ?? "features",
      map.style.landTextureScale,
      map.style.landTextureTint,
      map.style.landTextureTintStrength,
      map.style.oceanTextureScale,
      map.style.oceanTextureTint,
      map.style.oceanTextureTintStrength
    ].join(":");
    const textureSourceChanged = this.textureSourceVersion !== textureSourceVersion ||
      this.textureSource !== paperTexture ||
      this.oceanTextureSource !== oceanTexture;
    if (textureSourceChanged && (!viewportInteractive || this.textureSources.size === 0)) {
      releaseTextureLayers(this.textureSources.values());
      this.textureSources.clear();
      this.textureSourceVersion = textureSourceVersion;
      this.textureSource = paperTexture;
      this.oceanTextureSource = oceanTexture;
    }
    const requestedTextureScale = textureScaleForZoom(map, zoom);
    const textureScale = viewportInteractive && !this.textureSources.has(requestedTextureScale)
      ? nearestTextureScale(this.textureSources, requestedTextureScale) ?? requestedTextureScale
      : requestedTextureScale;
    if ((appearanceInteractive || !viewportInteractive) && !this.textureSources.has(textureScale)) {
      this.textureSources.set(
        textureScale,
        createTerrainTextureSources(map, paperTexture, textureScale, oceanTexture)
      );
      this.trimTextureSources(textureScale);
    }
    const texture = this.textureSources.get(textureScale);
    
    this.retainedMap = { ...map, style: { ...map.style } };
    this.retainedClips = clips;
    if (this.requestDraw) {
      this.compositor.draw(context, map, visible, clips, texture ?? null,
        (land) => {
          this.drawEffectedTerrain(land, map, visible);
          drawAreaColorFills(land, map, visible, effectOverride, id => this.areaPaths.path(map, geometryRevision, id, prepared?.terrainCoastline), this.opaqueBaseColor());
        });
    } else {
      
      this.drawEffectedTerrain(context, map, visible, clips);
      context.save(); context.clip(clips.land, "evenodd");
      drawAreaColorFills(context, map, visible, effectOverride, id => this.areaPaths.path(map, geometryRevision, id, prepared?.terrainCoastline), this.opaqueBaseColor());
      context.restore();
      if (texture) drawLiveTerrainComposite(context, null, texture, map, visible, clips);
    }
    return !this.pendingEffectVersion && !this.effectFailure;
  }

  drawAreaColors(
    context: CanvasRenderingContext2D,
    map: MapDocument,
    geometryRevision: number,
    terrainRevision: number,
    visible: Rect,
    boundaryGeometry: PreparedBoundaryGeometry | null,
    boundaryGeometryPending: boolean,
    candidates: readonly MapArea[] = Object.values(map.areas)
  ): void {
    if (boundaryGeometryPending) return;
    const areas = candidates.filter((area) =>
      areaVisualTerrain(area) === "land" &&
      !area.usesGlobalColor &&
      intersects(area.bounds, visible)
    );
    if (areas.length === 0) return;
    const prepared = currentBoundaryGeometry(map, geometryRevision, boundaryGeometry);
    const clips = this.terrainClips.clips(map, terrainRevision, prepared?.terrainCoast);
    context.save();
    context.globalCompositeOperation = "color";
    context.clip(clips.land, "evenodd");
    for (const area of areas) {
      const path = this.areaPaths.path(map, geometryRevision, area.id, prepared?.terrainCoastline);
      if (!path) continue;
      context.fillStyle = areaDisplayColor(map, area);
      context.fill(path, "evenodd");
    }
    context.restore();
  }

  invalidate(): void {
    this.effectRequest++;
    this.pendingEffectVersion = null;
    this.effectFailure = "";
    this.flatEffectColor = null;
    this.cpuEffects.invalidate();
    this.retainedMap = null;
    this.retainedClips = null;
    releaseCanvases([
      ...this.terrain,
      this.terrainSource,
      this.terrainEffectSource,
      this.effectedTerrain,
      this.effectsPreviewCanvas
    ]);
    releaseTextureLayers(this.textureSources.values());
    this.terrainVersion = null;
    this.effectVersion = null;
    this.terrain = [];
    this.terrainScale = null;
    this.terrainSource = null;
    this.terrainEffectSource = null;
    this.terrainEffectAreaIds = null;
    this.effectSourceKey = "";
    this.effectedTerrain = null;
    this.effectsPreviewCanvas = null;
    this.textureSources.clear();
    this.textureSourceVersion = "";
    this.textureSource = null;
    this.signatureMapUid = "";
    this.signatureAppearanceRevision = -1;
    this.terrainSignature = "";
    this.terrainMaskSignature = "";
    this.gpuEffects.invalidate();
    this.effectBackend = "none";
    this.terrainClips.invalidate();
    this.compositor.invalidate();
    this.areaPaths.invalidate();
  }

  drawTerrainFill(
    context: CanvasRenderingContext2D,
    map: MapDocument,
    geometryRevision: number,
    areaIds: readonly number[],
    zoom: number,
    visible: Rect,
    boundaryGeometry?: PreparedBoundaryGeometry | null
  ): void {
    const scale = textureScaleForZoom(map, zoom);
    const texture = this.textureSources.get(scale)
      ?? this.textureSources.get(nearestTextureScale(this.textureSources, scale) ?? scale);
    const empty = new Path2D();
    for (const areaId of areaIds) {
      const area = map.areas[areaId];
      if (!area || !intersects(area.bounds, visible)) continue;
      const prepared = currentBoundaryGeometry(map, geometryRevision, boundaryGeometry ?? null);
      const path = this.areaPaths.path(map, geometryRevision, areaId, prepared?.terrainCoastline);
      if (!path) continue;
      context.save();
      context.clip(path, "evenodd");
      const clips = this.terrainClips.clips(map, geometryRevision, prepared?.terrainCoast);
      context.clip(areaVisualTerrain(area) === "land" ? clips.land : clips.sea, "evenodd");
      context.fillStyle = areaDisplayColor(map, area);
      context.fillRect(visible.x, visible.y, visible.width, visible.height);
      if (texture) drawLiveTerrainComposite(context, null, texture, map, visible,
        areaVisualTerrain(area) === "land" ? { land: path, sea: empty } : { land: empty, sea: path });
      context.restore();
    }
  }

  private opaqueBaseColor(): string | null {
    const match = /^rgba\((\d+,\d+,\d+),1\)$/.exec(this.flatEffectColor ?? '');
    return match ? `rgb(${match[1]})` : null;
  }

  private rebuildTerrain(
    map: MapDocument,
    version: CacheVersion,
    clips: ReturnType<TerrainClipCache["clips"]>,
    terrainScale: typeof TERRAIN_CACHE_SCALES[number]
  ): void {
    releaseCanvases([
      ...this.terrain,
      this.terrainSource,
      this.terrainEffectSource,
      this.effectedTerrain
    ]);
    const canvas = createSolidTerrainCanvas(map.style.landColor);
    this.terrainSource = canvas;
    this.effectedTerrain = null;
    this.terrainEffectSource = null;
    this.terrainEffectAreaIds = null;
    this.terrain = [createClippedTerrainCanvas(
      canvas,
      map,
      clips,
      canvas.width * terrainScale,
      canvas.height * terrainScale
    )];
    this.terrainScale = terrainScale;
    this.terrainVersion = version;
    this.effectVersion = null;
  }

  private rebuildEffects(
    map: MapDocument,
    version: EffectVersion,
    override: AreaEffectOverride | null
  ): void {
    const request = ++this.effectRequest;
    this.effectFailure = "";
    const flatColor = uniformTerrainEffectColor(map, override);
    if (flatColor !== null) {
      if (this.flatEffectColor === null) {
        this.cpuEffects.invalidate();
        if (this.effectBackend === "cpu") releaseCanvas(this.effectedTerrain);
        this.gpuEffects.invalidate();
        releaseCanvas(this.terrainEffectSource);
        this.terrainEffectSource = null;
        this.terrainEffectAreaIds = null;
        this.effectSourceKey = "";
        this.effectedTerrain = null;
      }
      this.flatEffectColor = flatColor;
      this.pendingEffectVersion = null;
      this.effectVersion = version;
      this.effectBackend = "none";
      return;
    }
    this.flatEffectColor = null;
    if (!hasActiveEffects(map, override)) {
      this.cpuEffects.invalidate();
      this.pendingEffectVersion = null;
      releaseCanvas(this.effectedTerrain);
      if (this.terrainEffectSource && this.terrainEffectSource !== this.terrainSource) {
        releaseCanvas(this.terrainEffectSource);
      }
      this.terrainEffectSource = null;
      this.terrainEffectAreaIds = null;
      this.effectSourceKey = "";
      this.effectedTerrain = null;
      this.effectsPreviewCanvas = null;
      this.gpuEffects.invalidate();
      this.effectBackend = "none";
      this.effectVersion = version;
      return;
    }
    const sourceKey = `${map.uid}:${version.geometry}:${version.terrain}:${version.appearance}:${version.region.key}`;
    if (this.effectSourceKey !== sourceKey || !this.terrainEffectSource || !this.terrainEffectAreaIds) {
      releaseCanvas(this.terrainEffectSource);
      const source = createAreaEffectSource(map, version.region);
      this.terrainEffectSource = source.canvas;
      this.terrainEffectAreaIds = source.areaIds;
      this.effectSourceKey = sourceKey;
    }
    const gpuTerrain = this.gpuEffects.render(this.terrainEffectSource, map, {
      geometry: version.geometry,
      terrain: version.terrain,
      source: version.appearance,
      effects: version.effects,
      preview: version.preview,
      resolution: version.resolution,
      region: version.region
    }, this.terrainEffectAreaIds, override);
    if (!gpuTerrain && this.requestDraw) {
      this.pendingEffectVersion = version;
      const image = this.terrainEffectSource.getContext("2d")!.getImageData(
        0, 0, this.terrainEffectSource.width, this.terrainEffectSource.height);
      this.cpuEffects.render({ image: { data: image.data, width: image.width, height: image.height,
        coordinates: effectCoordinates(map, version.region) },
        areaIds: this.terrainEffectAreaIds.slice(), areas: map.areas, override }, (canvas) => {
        if (request !== this.effectRequest) { releaseCanvas(canvas); return; }
        if (this.effectBackend === "cpu") releaseCanvas(this.effectedTerrain);
        this.effectedTerrain = canvas;
        this.effectVersion = version;
        this.pendingEffectVersion = null;
        this.effectBackend = "cpu";
        this.requestDraw?.();
      }, (message) => {
        if (request !== this.effectRequest) return;
        this.pendingEffectVersion = null;
        this.effectVersion = version;
        this.effectFailure = message;
        console.error("Area effects rendering failed", message);
        this.requestDraw?.();
      });
      return;
    }
    this.pendingEffectVersion = null;
    const effected = gpuTerrain ?? createCpuEffectCanvas(this.terrainEffectSource, map, this.terrainEffectAreaIds, override, version.region);
    if (this.effectBackend === "cpu") releaseCanvas(this.effectedTerrain);
    this.effectedTerrain = effected;
    this.effectsPreviewCanvas = null;
    this.effectBackend = gpuTerrain ? "webgl2" : "cpu";
    this.effectVersion = version;
  }

  private drawEffectedTerrain(
    context: CanvasRenderingContext2D, map: MapDocument, visible: Rect,
    clips?: ReturnType<TerrainClipCache["clips"]>
  ): void {
    if (this.flatEffectColor !== null) {
      context.save();
      if (clips) context.clip(clips.land, "evenodd");
      context.fillStyle = this.flatEffectColor;
      context.fillRect(visible.x, visible.y, visible.width, visible.height);
      context.restore();
      return;
    }
    const region = this.effectVersion?.region.bounds;
    if (!this.effectedTerrain || !region) {
      if (this.terrainSource) drawTerrainComposite(context, this.terrainSource, null, map, visible, clips);
      return;
    }
    context.save();
    if (clips) context.clip(clips.land, "evenodd");
    
    context.save();
    const uncovered = new Path2D();
    uncovered.rect(visible.x, visible.y, visible.width, visible.height);
    const left = Math.max(visible.x, region.x), top = Math.max(visible.y, region.y);
    const right = Math.min(visible.x + visible.width, region.x + region.width);
    const bottom = Math.min(visible.y + visible.height, region.y + region.height);
    if (right > left && bottom > top) uncovered.rect(left, top, right - left, bottom - top);
    context.clip(uncovered, "evenodd");
    context.fillStyle = map.style.landColor;
    context.fillRect(visible.x, visible.y, visible.width, visible.height);
    context.restore();
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(this.effectedTerrain, region.x, region.y, region.width, region.height);
    context.restore();
  }

  get effectsBackend(): "none" | "webgl2" | "cpu" {
    return this.effectBackend;
  }

  get effectsDiagnostic(): string {
    return this.effectFailure || (this.pendingEffectVersion ? "cpu-pending" : this.gpuEffects.diagnostic);
  }

  get effectPreviewCanvas(): HTMLCanvasElement | null {
    return this.effectsPreviewCanvas;
  }

  drawRetainedTerrain(
    context: CanvasRenderingContext2D,
    map: MapDocument,
    zoom: number,
    visible: Rect
  ): boolean {
    const retained = this.retainedMap;
    if (!retained || retained.uid !== map.uid || retained.width !== map.width ||
      retained.height !== map.height || !this.retainedClips || !this.terrainSource) return false;
    context.save();
    context.beginPath();
    context.rect(0, 0, retained.width, retained.height);
    context.clip();
    context.fillStyle = retained.style.oceanColor;
    context.fillRect(0, 0, retained.width, retained.height);
    this.drawCachedTerrain(context, retained, zoom, visible, this.retainedClips);
    context.restore();
    return true;
  }

  get effectsError(): string { return this.effectFailure; }

  private drawCachedTerrain(
    context: CanvasRenderingContext2D,
    map: MapDocument,
    zoom: number,
    visible: Rect,
    clips?: ReturnType<TerrainClipCache["clips"]>,
    viewportInteractive = false
  ): void {
    if (this.terrainVersion?.mapUid !== map.uid) return;
    clips ??= this.retainedClips ?? undefined;
    const textureScale = textureScaleForZoom(map, zoom);
    const terrain = clips ? this.terrainSource : this.terrain.at(-1);
    if (!terrain) return;
    if (!clips) {
      drawTerrainComposite(
        context,
        terrain,
        null,
        map,
        visible,
        undefined,
        viewportInteractive ? "low" : "high",
        !viewportInteractive
      );
      return;
    }
    const texture = this.textureSources.get(textureScale)
      ?? this.textureSources.get(nearestTextureScale(this.textureSources, textureScale) ?? textureScale);
    if (texture) {
      this.drawEffectedTerrain(context, map, visible, clips);
      drawLiveTerrainComposite(
        context,
        null,
        texture,
        map,
        visible,
        clips,
        viewportInteractive ? "low" : "high",
        !viewportInteractive
      );
    } else {
      this.drawEffectedTerrain(context, map, visible, clips);
    }
  }

  private resolveAppearanceVersions(
    map: MapDocument,
    appearanceRevision: number
  ): { terrain: number; mask: number } {
    if (this.signatureMapUid === map.uid && this.signatureAppearanceRevision === appearanceRevision) {
      return { terrain: this.terrainAppearanceVersion, mask: this.terrainMaskVersion };
    }
    const areas = Object.values(map.areas).sort((left, right) => left.id - right.id);
    const nextTerrainSignature = [
      map.style.oceanColor,
      map.style.landColor,
      ...areas.map((area) => `${area.id}:${areaVisualTerrain(area)}:${area.usesGlobalColor}:${areaDisplayColor(map, area)}`)
    ].join("|");
    const nextMaskSignature = areas.map((area) => `${area.id}:${areaVisualTerrain(area)}`).join("|");
    if (this.signatureMapUid !== map.uid || this.terrainSignature !== nextTerrainSignature) {
      this.terrainSignature = nextTerrainSignature;
      this.terrainAppearanceVersion += 1;
    }
    if (this.signatureMapUid !== map.uid || this.terrainMaskSignature !== nextMaskSignature) {
      this.terrainMaskSignature = nextMaskSignature;
      this.terrainMaskVersion += 1;
    }
    this.signatureMapUid = map.uid;
    this.signatureAppearanceRevision = appearanceRevision;
    return { terrain: this.terrainAppearanceVersion, mask: this.terrainMaskVersion };
  }

  private trimTextureSources(current: TerrainTextureScale): void {
    while (this.textureSources.size > 1) {
      const target = [...this.textureSources.keys()]
        .filter((scale) => scale !== current)
        .sort((left, right) => Math.abs(Math.log(right / current)) - Math.abs(Math.log(left / current)))[0];
      if (target === undefined) return;
      const layer = this.textureSources.get(target);
      if (layer) releaseCanvases([layer.land, layer.ocean, layer.paper]);
      this.textureSources.delete(target);
    }
  }

}

function sameEffectConfiguration(left: EffectVersion | null, right: EffectVersion): boolean {
  return sameVersion(left, right) &&
    left?.terrain === right.terrain &&
    left?.effects === right.effects &&
    left.preview === right.preview &&
    left.resolution === right.resolution &&
    left.interactive === right.interactive;
}

function sameEffectVersion(left: EffectVersion | null, right: EffectVersion): boolean {
  return sameEffectConfiguration(left, right) && left?.region.key === right.region.key;
}

function terrainScaleForZoom(map: MapDocument, zoom: number): typeof TERRAIN_CACHE_SCALES[number] {
  const projectedCellSize = map.gridSize * zoom;
  return TERRAIN_CACHE_SCALES.find((scale) => scale >= projectedCellSize) ?? TERRAIN_CACHE_SCALES.at(-1)!;
}

function textureScaleForZoom(map: MapDocument, zoom: number): TerrainTextureScale {
  const requested = terrainTextureRasterScale(map, zoom / 1.4);
  return TERRAIN_TEXTURE_SCALES.find((scale) => scale >= requested) ?? TERRAIN_TEXTURE_SCALES.at(-1)!;
}

function nearestTextureScale(
  textures: ReadonlyMap<TerrainTextureScale, TerrainTextureLayer>,
  requested: TerrainTextureScale
): TerrainTextureScale | null {
  return [...textures.keys()].sort((left, right) =>
    Math.abs(Math.log(left / requested)) - Math.abs(Math.log(right / requested))
  )[0] ?? null;
}

function createCpuEffectCanvas(
  source: HTMLCanvasElement,
  map: MapDocument,
  areaIds: Int16Array,
  override: AreaEffectOverride | null,
  region: AreaEffectRegion
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (!context) return source;
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  applyAreaEffectsToRaster({ data: image.data, width: image.width, height: image.height,
    coordinates: effectCoordinates(map, region) }, areaIds, map.areas, override);
  context.putImageData(image, 0, 0);
  return canvas;
}

function hasActiveEffects(map: MapDocument, override: AreaEffectOverride | null): boolean {
  if (Object.values(map.areas).some((area) => !isDefaultAreaEffects(area.effects))) return true;
  return Boolean(
    override &&
    override.targetAreaIds.size > 0 &&
    override.value !== DEFAULT_AREA_EFFECTS[override.key]
  );
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x <= right.x + right.width &&
    left.x + left.width >= right.x &&
    left.y <= right.y + right.height &&
    left.y + left.height >= right.y;
}

const SPATIAL_EFFECT_KEYS = (Object.keys(DEFAULT_AREA_EFFECTS) as Array<keyof typeof DEFAULT_AREA_EFFECTS>)
  .filter(key => key !== "opacity" && key !== "contrast" && key !== "exposure");

function uniformTerrainEffectColor(map: MapDocument, override: AreaEffectOverride | null): string | null {
  const hex = /^#([\da-f]{6})$/i.exec(map.style.landColor)?.[1];
  if (!hex) return null;
  let basic: { opacity: number; contrast: number; exposure: number } | null = null;
  for (const area of Object.values(map.areas)) {
    if (areaVisualTerrain(area) !== "land") continue;
    const targeted = override?.targetAreaIds.has(area.id);
    const value = (key: keyof typeof DEFAULT_AREA_EFFECTS): number =>
      targeted && override!.key === key ? override!.value : area.effects?.[key] ?? DEFAULT_AREA_EFFECTS[key];
    if (SPATIAL_EFFECT_KEYS.some(key => value(key) !== DEFAULT_AREA_EFFECTS[key])) return null;
    const opacity = value("opacity"), contrast = value("contrast"), exposure = value("exposure");
    if (basic && (opacity !== basic.opacity || contrast !== basic.contrast || exposure !== basic.exposure)) return null;
    basic ??= { opacity, contrast, exposure };
  }
  const { opacity, contrast, exposure } = basic ?? DEFAULT_AREA_EFFECTS;
  const channels = [0, 2, 4].map(offset => Math.round(Math.max(0, Math.min(1,
    (parseInt(hex.slice(offset, offset + 2), 16) / 255 * 2 ** exposure - 0.5) * contrast + 0.5)) * 255));
  return `rgba(${channels.join(",")},${opacity})`;
}

function effectCoordinates(map: MapDocument, region: AreaEffectRegion) {
  return { x: region.bounds.x / map.gridSize, y: region.bounds.y / map.gridSize,
    step: region.step / map.gridSize, gridSize: map.gridSize };
}

function releaseTextureLayers(layers: Iterable<TerrainTextureLayer>): void {
  for (const layer of layers) releaseCanvases([layer.land, layer.ocean, layer.paper]);
}

function releaseCanvases(canvases: Iterable<HTMLCanvasElement | null>): void {
  const released = new Set<HTMLCanvasElement>();
  for (const canvas of canvases) {
    if (!canvas || released.has(canvas)) continue;
    released.add(canvas);
    releaseCanvas(canvas);
  }
}

function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function currentBoundaryGeometry(
  map: MapDocument,
  geometryRevision: number,
  prepared: PreparedBoundaryGeometry | null
): PreparedBoundaryGeometry | null {
  return prepared?.mapUid === map.uid && prepared.revision === geometryRevision ? prepared : null;
}
