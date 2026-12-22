import type { AreaEffectScope, MapDocument } from "@wc2/domain";

export function resolveEffectTargetIds(
  map: MapDocument,
  selection: readonly number[],
  scope: AreaEffectScope
): number[] {
  if (scope === "selection") return selection.filter((id) => Boolean(map.areas[id]));
  return Object.values(map.areas)
    .filter((area) => scope === "global" || area.terrain === scope)
    .map((area) => area.id)
    .sort((left, right) => left - right);
}

export function effectTargetKey(ids: readonly number[]): string {
  let hash = 2166136261;
  for (const id of ids) {
    hash ^= id;
    hash = Math.imul(hash, 16777619);
  }
  return `${ids.length}:${(hash >>> 0).toString(36)}`;
}
