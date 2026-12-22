import type {
  ImageVisualLayer,
  LineworkVisualLayer,
  MapAnnotationAsset,
  MapContentVisualLayer,
  MapDocument,
  MapProject,
  PaintVisualLayer
} from "@wc2/domain";
import type { ArchivedNativeVisualSource } from "./native-visuals";
import type { ArchivedLegacyPackage } from "./legacy-package";

export interface ArchivedAsset {
  name: string;
  mimeType: string;
  file: string;
  textureSampling?: "stretch" | "source" | "features";
  bounds?: import("@wc2/domain").Rect;
}

export interface ArchivedAnnotationAsset extends Omit<MapAnnotationAsset, "dataUrl"> {
  file: string;
}

export interface ArchivedTextureLibraryEntry extends ArchivedAsset {
  id: string;
  kind: "land" | "sea";
  enabled: boolean;
}

export interface ArchivedImageVisualLayer extends Omit<ImageVisualLayer, "asset"> {
  asset: ArchivedAsset;
}

export type ArchivedVisualLayer = MapContentVisualLayer | LineworkVisualLayer | PaintVisualLayer | ArchivedImageVisualLayer;

export interface ArchivedMap extends Omit<MapDocument, "areaIds" | "background" | "sourceMask" | "sourceColorGrid" | "areaTexture" | "oceanTexture" | "textureLibrary" | "annotationAssets" | "visualLayers" | "nativeVisuals" | "legacyPackage"> {
  legacyPackage?: ArchivedLegacyPackage;
  areaIdsFile: string;
  background?: ArchivedAsset;
  sourceMask?: ArchivedAsset;
  sourceColorGrid?: ArchivedAsset;
  areaTexture?: ArchivedAsset;
  oceanTexture?: ArchivedAsset;
  textureLibrary?: ArchivedTextureLibraryEntry[];
  annotationAssets: ArchivedAnnotationAsset[];
  visualLayers: ArchivedVisualLayer[];
  nativeVisuals?: ArchivedNativeVisualSource;
}

export interface ArchivedProject extends Omit<MapProject, "maps"> {
  maps: ArchivedMap[];
}
