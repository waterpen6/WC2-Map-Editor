export const PROJECT_FORMAT_VERSION = 8;
export const NATIVE_GRID_SIZE = 8;
export const MAX_NATIVE_AREA_COUNT = 32_767;
export const MAX_NATIVE_AREA_ID = MAX_NATIVE_AREA_COUNT - 1;
export const MAX_MAP_OBJECT_GROUPS = 256;

export type TerrainType = "land" | "sea";
export type AreaType = "normal" | "capital" | "port" | "large city" | "normal city";
export type ToolMode = "select" | "tax" | "economy" | "brush" | "paint" | "linework" | "fill" | "erase" | "label" | "annotation";
export type BrushShape = "circle" | "square" | "diamond";
export type EraserMode = "boundary" | "free";
export type LineworkSnapMode = "free" | "magnetic";
export type PaintBrushMode = "normal" | "dissolve" | "airbrush" | "icon" | "blur" | "sharpen" | "erase";
export type PaintFalloff = "linear" | "exponential" | "soft";
export type PaintIconRotationMode = "fixed" | "follow-path";
export type PaintIconTintMode = "none" | "tint" | "colorize";
export type AreaEffectScope = "selection" | "global" | "land" | "sea";
export type RegionResizeDirection = "expand" | "shrink";
export type BoundaryLineStyle = "solid" | "dashed";
export type CoastGlowPlacement = "inner" | "outer";
export type CoastEffectMode = "solid" | "gradient";
export type BoundaryPlacement = "above" | "below";
export type MapObjectBoundaryPlacement = BoundaryPlacement | "inherit";

export interface AreaEffects {
  opacity: number;
  contrast: number;
  exposure: number;
  gaussianBlur: number;
  sharpen: number;
  noise: number;
  dustAndScratches: number;
  emboss: number;
  pointillize: number;
  highPass: number;
  stylize: number;
  extrude: number;
  wave: number;
  ripple: number;
  squeeze: number;
  distort: number;
  stretch: number;
}

export interface AreaEffectOverride {
  key: keyof AreaEffects;
  value: number;
  targetAreaIds: ReadonlySet<number>;
}

export interface AreaEffectPreset {
  format: "wc2-area-effects";
  version: 1;
  name: string;
  effects: AreaEffects;
}

export interface MapStylePreset {
  format: "wc2-map-style";
  version: 1;
  name: string;
  style: MapStyle;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect extends Point {
  width: number;
  height: number;
}

export interface AreaAnchors {
  army: Point;
  construction: Point;
  installation: Point;
}

export interface MapArea {
   
  multipartTerritory?: boolean;
  id: number;
  sourceAreaIds?: number[];
  sourceXmlIds?: number[];
  economyEdited?: Array<"tax" | "industry" | "type">;
  resourceYields?: Record<string, number>;
  resourceEdits?: string[];
  name: string;
  color: string;
  usesGlobalColor: boolean;
  terrain: TerrainType;
   
  visualTerrain?: TerrainType;
  movementCost?: number;
  entryCosts?: Record<number, number>;
  unitCapacity?: number;
  attackBonus?: number | undefined;
  defenseBonus?: number | undefined;
  type: AreaType;
  tax: number;
  industry: number;
  bounds: Rect;
  anchors: AreaAnchors;
  tags: string[];
  effects: AreaEffects;
}

export interface MapObjectGroup {
  id: string;
  name: string;
}

export interface MapLabel {
  id: string;
  text: string;
  groupId: string | null;
  boundaryPlacement: MapObjectBoundaryPlacement;
  position: Point;
  fontFamily: string;
  fontSize: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  align: "left" | "center" | "right";
  rotation: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
  skewY: number;
  bend: number;
  opacity: number;
  visible: boolean;
}

export interface MapAnnotationAsset extends SourceAsset {
  id: string;
  name: string;
  width: number;
  height: number;
}

export interface MapAnnotation {
  id: string;
  assetId: string;
  name: string;
  groupId: string | null;
  boundaryPlacement: MapObjectBoundaryPlacement;
  position: Point;
  size: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
  skewY: number;
  bend: number;
  opacity: number;
  visible: boolean;
}

export interface LayerState {
  background: boolean;
  terrain: boolean;
  borders: boolean;
  annotations: boolean;
  labels: boolean;
}

export interface VisualLayerBase {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
}

export interface MapVectorBoundary {
  id: string;
  areaA: number;
  areaB: number;
  points: Point[];
  bounds: Rect;
  closed: boolean;
}

export interface MapVectorAreaShape {
  areaId: number;
  loops: Point[][];
}

export interface MapContentVisualLayer extends VisualLayerBase {
  kind: "map";
  sourceCoastVersion?: number;
  vectorBoundaries: MapVectorBoundary[];
  vectorAreaShapes: MapVectorAreaShape[];
}

export type ImageTextureTerrain = TerrainType | "both";

export interface ImageVisualLayer extends VisualLayerBase {
  kind: "image";
  asset: SourceAsset;
   
  texture?: boolean;
   
  textureTerrain?: ImageTextureTerrain;
  bounds?: Rect;
}

export interface LineworkStroke {
  id: string;
  points: Point[];
  bounds: Rect;
  closed: boolean;
}

export interface LineworkVisualLayer extends VisualLayerBase {
  kind: "linework";
  strokes: LineworkStroke[];
}

export interface PaintStroke {
  id: string;
  mode: PaintBrushMode;
  boundaryPlacement: BoundaryPlacement;
  points: Point[];
  bounds: Rect;
  size: number;
  color: string;
  opacity: number;
  hardness: number;
  spacing: number;
  density: number;
  scatter: number;
  falloff: PaintFalloff;
  flow: number;
  intensity: number;
  iconAssetId: string | null;
  iconRotation: number;
  iconRotationMode: PaintIconRotationMode;
  iconSizeJitter: number;
  iconAngleJitter: number;
  iconTintMode: PaintIconTintMode;
  seed: number;
}

export interface PaintVisualLayer extends VisualLayerBase {
  kind: "paint";
  strokes: PaintStroke[];
}

export type MapVisualLayer = MapContentVisualLayer | ImageVisualLayer | LineworkVisualLayer | PaintVisualLayer;

export interface MapStyle {
  oceanColor: string;
  landColor: string;
  borderColor: string;
  borderWidth: number;
  borderLineStyle: BoundaryLineStyle;
  internalDashLength: number;
  internalDashGap: number;
  seaBorderColor: string;
  seaBorderWidth: number;
  seaBorderLineStyle: BoundaryLineStyle;
  seaInternalDashLength: number;
  seaInternalDashGap: number;
  coastColor: string;
  coastWidth: number;
  coastLineStyle: BoundaryLineStyle;
  coastEffectMode: CoastEffectMode;
  coastGlowEnabled: boolean;
  coastGlowPlacement: CoastGlowPlacement;
  coastGlowColor: string;
  coastGlowWidth: number;
  coastGlowOffset: number;
  coastGlowOpacity: number;
  coastShadowEnabled: boolean;
  coastShadowColor: string;
  coastShadowWidth: number;
  coastShadowOffset: number;
  coastShadowOpacity: number;
  landTextureOpacity: number;
  landTextureScale: number;
  landTextureTint: string;
  landTextureTintStrength: number;
   
  landTextureFollowsColor?: boolean;
  oceanTextureOpacity: number;
  oceanTextureScale: number;
  oceanTextureTint: string;
  oceanTextureTintStrength: number;
  oceanTextureFollowsColor?: boolean;
  selectedColor: string;
  blockedColor: string;
  labelColor: string;
  labelStrokeColor: string;
  objectBoundaryPlacement: BoundaryPlacement;
}

export interface SourceAsset {
  name: string;
  mimeType: string;
  dataUrl: string;
  blob?: Blob;
   
  textureSampling?: "stretch" | "source" | "features";
  bounds?: Rect;
}

export interface NativeVisualFile {
  name: string;
  data: Uint8Array;
}

export interface NativeVisualSource {
  version: 1;
   
  rendererVersion?: number;
   
  appearanceAssetHashes?: Record<string, string>;
  artworkRepairVersion?: number;
   
  recovery?: {
    version: 1;
    appearance: string;
    gridSha256: string;
    sourceSha256: string;
    files: Record<string, string>;
    source: Omit<NativeVisualSource, 'recovery'>;
  };
   
  canvasBounds?: Rect;
   
  editable?: boolean;
  mapId: number;
  width: number;
  height: number;
  gridSize: number;
  wrapX: boolean;
  areaIds: Int16Array;
  appearance: string;
  bakedLabels: MapLabel[];
  bakedAnnotations: MapAnnotation[];
  files: NativeVisualFile[];
}

export type TextureLibraryKind = "land" | "sea";

export interface TextureLibraryEntry extends SourceAsset {
  id: string;
  kind: TextureLibraryKind;
  enabled: boolean;
}

export type TerrainColorMode = "auto" | "dark-land" | "light-land";

export interface ImageImportRecipe {
  mode: "smart" | "mask";
  terrainColorMode?: TerrainColorMode;
  clusterCount: number;
  minComponentCells: number;
  colorTolerance: number;
  transparentThreshold: number;
  targetAreaCount?: number;
  landAreaCountRatio?: number;
  areaLimitMergePriority?: "land" | "sea";
  subdivideAreas?: boolean;
  reuseExistingAreas?: boolean;
  strictSourceRegions?: boolean;
  strictSubdivision?: boolean;
  strictMinRegionPixels?: number;
}

export interface LegacyPackageSource {
  version: 1 | 2 | 3;
  files: Array<{ name: string; data: Uint8Array }>;
}

export interface MapDocument {
  uid: string;
  legacyPackage?: LegacyPackageSource;
  sourceXml?: { economy?: string; mapList?: string };
  unmappedAreaIds?: number[];
  roundtrip?: MapRoundtrip;
  mapId: number;
  name: string;
  width: number;
  height: number;
  gridSize: number;
  wrapX: boolean;
  areaIds: Int16Array;
  areas: Record<number, MapArea>;
  adjacency: Record<number, number[]>;
  blockedEdges: string[];
  oneWayEdges?: Array<{ from: number; to: number }> | undefined;
  labels: MapLabel[];
  labelGroups: MapObjectGroup[];
  annotations: MapAnnotation[];
  annotationGroups: MapObjectGroup[];
  annotationAssets: MapAnnotationAsset[];
  layers: LayerState;
  visualLayers: MapVisualLayer[];
  style: MapStyle;
  background?: SourceAsset;
  sourceMask?: SourceAsset;
  sourceColorGrid?: SourceAsset;
  imageImport?: ImageImportRecipe;
  areaTexture?: SourceAsset;
  oceanTexture?: SourceAsset;
  textureLibrary?: TextureLibraryEntry[];
  nativeVisuals?: NativeVisualSource;
}

export interface MapRoundtrip {
  version: 1;
  mapId: number;
  geometrySha256: string;
  areas: Record<number, { tax: number; industry: number; areaType: AreaType }>;
  origins: Record<number, number[]>;
  edits?: Record<number, Array<"tax" | "industry" | "type">>;
  resourceEconomy?: MapResourceEconomy;
  objectTuning?: { version: 1; placements: Record<string, { x: number; y: number; scaleX: number; scaleY: number; typeKey?: string; originX?: number; originY?: number }> };
  transform: { scaleX: number; scaleY: number; offsetX: number; offsetY: number };
}

export interface MapResourceEconomy {
  definitions: { version: number; resources?: Array<{ id: string; name: string; icon: string }>; buildings?: unknown[]; [key: string]: unknown };
  baseline: Array<{ areaId: number; values: Array<{ resource: string; amount: number }> }>;
  areas: Array<{ areaId: number; values: Array<{ resource: string; amount: number }> }>;
  edits: Record<number, string[]>;
  icons: Record<string, number[]>;
}

export interface MapProject {
  formatVersion: number;
  id: string;
  name: string;
  activeMapId: number;
  maps: MapDocument[];
  createdAt: string;
  updatedAt: string;
   
  retainedArchiveFiles?: Array<{ name: string; data: Uint8Array }>;
}

export interface AreaPatch {
  id: number;
  values: Partial<Pick<MapArea, "name" | "color" | "usesGlobalColor" | "terrain" | "type" | "tax" | "industry" | "effects">>;
}

export interface RasterChange {
  index: number;
  before: number;
  after: number;
}

export interface RasterChangeCollection extends Iterable<RasterChange> {
  readonly length: number;
  readonly normalized?: boolean;
}

export interface RasterAreaStyle {
  areaId: number;
  terrain: TerrainType;
  color: string;
  usesGlobalColor?: boolean;
  inheritFromAreaId?: number;
}

export interface IdRemap {
  sourceId: number;
  targetId: number;
}
