import {
  remapMapVectorTopology,
  type MapVisualLayer,
  type TerrainDivisionMergePlan
} from "@wc2/domain";

export function createTerrainDivisionMergeVisualLayers(
  beforeLayers: readonly MapVisualLayer[],
  plan: TerrainDivisionMergePlan
): MapVisualLayer[] {
  const remappedLayers = remapMapVectorTopology(
    beforeLayers,
    (areaId) => plan.remap.get(areaId) ?? null
  );
  const beforeMapLayer = beforeLayers.find((layer) => layer.kind === "map");
  if (!beforeMapLayer) return [...remappedLayers];
  const shapedAreaIds = new Set(beforeMapLayer.vectorAreaShapes.map((shape) => shape.areaId));
  const sourcesByTarget = new Map<number, number[]>();
  for (const [source, target] of plan.remap) {
    const sources = sourcesByTarget.get(target);
    if (sources) sources.push(source);
    else sourcesByTarget.set(target, [source]);
  }
  const incompleteTargets = new Set<number>();
  for (const [target, sources] of sourcesByTarget) {
    if (sources.length > 1 && sources.some((source) => !shapedAreaIds.has(source))) {
      incompleteTargets.add(target);
    }
  }
  if (incompleteTargets.size === 0) return [...remappedLayers];
  return remappedLayers.map((layer) => layer.kind === "map"
    ? {
        ...layer,
        vectorAreaShapes: layer.vectorAreaShapes.filter((shape) => !incompleteTargets.has(shape.areaId))
      }
    : layer
  );
}
