import { placeAreaArmyAnchors, type MapDocument, type TerrainDivisionMergePlan } from "@wc2/domain";

export function placeMergedAreaArmies(
  map: MapDocument, plan: TerrainDivisionMergePlan, repaired: ReadonlySet<number> = new Set()
): void {
  const counts = new Uint16Array(Math.max(-1, ...Object.keys(map.areas).map(Number)) + 1);
  for (const target of plan.remap.values()) counts[target] = counts[target]! + 1;
  const targets = new Set(repaired);
  for (let id = 0; id < counts.length; id++) if (counts[id]! > 1) targets.add(id);
  placeAreaArmyAnchors(map, targets);
}
