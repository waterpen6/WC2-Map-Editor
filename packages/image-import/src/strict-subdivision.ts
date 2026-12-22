import { t } from '@wc2/i18n';
import { connectedComponents, partitionTerrainComponents } from './regions';
import { LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE } from './terrain-mask';
import type { SourceFillRegions } from './source-fill-regions';
import type { ImageImportOptions, ImageImportResult } from './types';

export function subdivideSourceRegions(source: SourceFillRegions, labels: Int32Array, sea: ReadonlySet<number>,
  width: number, height: number, options: ImageImportOptions) {
  const components = connectedComponents(labels, [], width, height, options.wrapX ?? true, -1);
  for (const part of components) part.color = source.palette[part.source]!;
  const terrain = Int32Array.from(labels, id => id < 0 ? -1 : sea.has(id) ? SEA_TERRAIN_SOURCE : LAND_TERRAIN_SOURCE);
  const partition = partitionTerrainComponents(components, labels.length, width, height, options.wrapX ?? true,
    options.targetAreaCount ?? components.length, options.landAreaCountRatio ?? 50, terrain, undefined, true, true);
  const sizes = new Array<number>(partition.sources.length).fill(0);
  const nextLabels = Int32Array.from(partition.areaIds);
  for (let cell = 0; cell < labels.length; cell++) {
    const next = nextLabels[cell]!, previous = labels[cell]!;
    if ((next < 0) !== (previous < 0) || next >= 0 && partition.sources[next] !== previous) {
      throw new Error(t('error.imageStrictInvariant'));
    }
    if (next >= 0) sizes[next] = sizes[next]! + 1;
  }
  if (sizes.some(size => size === 0)) throw new Error(t('error.imageStrictInvariant'));
  return {
    source: { ...source, labels: nextLabels, sizes, palette: partition.colors,
      fillByRegion: partition.sources.map(id => source.fillByRegion[id]!),
      sourceRegionByRegion: partition.sources.map(id => source.sourceRegionByRegion?.[id] ?? id) },
    labels: nextLabels,
    sea: new Set(partition.sources.flatMap((id, index) => sea.has(id) ? [index] : []))
  };
}

export function strictSubdivisionWarnings(options: ImageImportOptions, result: ImageImportResult): void {
  if (!options.strictSourceRegions || !options.strictSubdivision) return;
  const areas = Object.values(result.map.areas);
  const land = areas.filter(area => area.terrain === 'land').length;
  if (areas.length !== options.targetAreaCount || land !== Math.round(areas.length * (options.landAreaCountRatio ?? 50) / 100)) {
    result.warnings.push(t('warning.imageStrictAllocation', { count: areas.length, land, sea: areas.length - land }));
  }
}
