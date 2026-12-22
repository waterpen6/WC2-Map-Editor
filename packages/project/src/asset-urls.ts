import type { MapDocument, MapProject, SourceAsset } from "@wc2/domain";


export function releaseProjectAssetUrls(project: MapProject, retained?: MapProject): void {
  releaseAssetUrls(project.maps, retained?.maps ?? []);
}

export function releaseMapAssetUrls(map: MapDocument, retainedMaps: readonly MapDocument[]): void {
  releaseAssetUrls([map], retainedMaps);
}

function releaseAssetUrls(sourceMaps: readonly MapDocument[], retainedMaps: readonly MapDocument[]): void {
  const retained = collectAssetUrls(retainedMaps);
  for (const url of collectAssetUrls(sourceMaps)) {
    if (!retained.has(url)) URL.revokeObjectURL(url);
  }
}

function collectAssetUrls(maps: readonly MapDocument[]): Set<string> {
  const urls = new Set<string>();
  const collect = (asset: SourceAsset | undefined): void => {
    if (asset?.blob && asset.dataUrl.startsWith("blob:")) urls.add(asset.dataUrl);
  };
  for (const map of maps) {
    collect(map.background);
    collect(map.sourceMask);
    collect(map.sourceColorGrid);
    collect(map.areaTexture);
    collect(map.oceanTexture);
    for (const entry of map.textureLibrary ?? []) collect(entry);
    for (const asset of map.annotationAssets) collect(asset);
    for (const layer of map.visualLayers) {
      if (layer.kind === "image") collect(layer.asset);
    }
  }
  return urls;
}
