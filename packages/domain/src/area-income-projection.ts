import type { MapArea, MapDocument } from "./types";

export function distributeAreaIncome(value: number, weights: ReadonlyMap<number, number>): Map<number, number> {
  const total = [...weights.values()].reduce((sum, count) => sum + count, 0);
  if (total <= 0) return new Map();
  const amount = Math.abs(value);
  let allocated = 0;
  const result = new Map<number, number>();
  const remainders: Array<{ id: number; remainder: number }> = [];
  for (const [id, count] of weights) {
    const numerator = amount * count;
    const base = Math.floor(numerator / total);
    result.set(id, base);
    allocated += base;
    remainders.push({ id, remainder: numerator % total });
  }
  remainders.sort((a, b) => b.remainder - a.remainder || a.id - b.id);
  for (let index = 0; index < amount - allocated; index += 1) {
    const id = remainders[index]!.id;
    result.set(id, result.get(id)! + 1);
  }
  for (const [id, amount] of result) result.set(id, amount * Math.sign(value));
  return result;
}

export function projectAreaIncome(
  map: MapDocument,
  sources: ReadonlyMap<number, MapArea>,
  relations: ReadonlyMap<number, ReadonlyMap<number, number>>
): void {
  const steps = projectAreaIncomeSteps(map, sources, relations);
  while (!steps.next().done) {   }
}

export function* projectAreaIncomeSteps(
  map: MapDocument,
  sources: ReadonlyMap<number, MapArea>,
  relations: ReadonlyMap<number, ReadonlyMap<number, number>>
): Generator<void, void> {
  const totals = new Map<number, { tax: number; industry: number }>();
  const edits = new Map<number, Set<"tax" | "industry" | "type">>();
  const types = new Map<number, MapArea["type"]>();
  const resources = new Map<number, Record<string, number>>();
  const resourceEdits = new Map<number, Set<string>>();
  let processed = 0;
  for (const [source, weights] of relations) {
    const area = sources.get(source);
    if (!area) continue;
    const tax = distributeAreaIncome(area.tax, weights);
    const industry = distributeAreaIncome(area.industry, weights);
    for (const [resource, amount] of Object.entries(area.resourceYields ?? {})) {
      for (const [target, value] of distributeAreaIncome(amount, weights)) {
        const total: Record<string, number> = resources.get(target) ?? Object.create(null);
        total[resource] = (total[resource] ?? 0) + value;
        if(total[resource]! > 999999) throw new Error(`地块 ${target} 的资源收益超过上限，请减少合并范围。`);
        resources.set(target,total);
      }
    }
    for (const id of weights.keys()) {
      const total = totals.get(id) ?? { tax: 0, industry: 0 };
      total.tax += tax.get(id) ?? 0;
      total.industry += industry.get(id) ?? 0;
      totals.set(id, total);
      const fields = edits.get(id) ?? new Set<"tax" | "industry" | "type">();
      for (const field of area.economyEdited ?? []) fields.add(field);
      edits.set(id, fields);
      const changed = resourceEdits.get(id) ?? new Set<string>();
      for(const resource of area.resourceEdits ?? []) changed.add(resource);
      resourceEdits.set(id,changed);
    }
    if (area.type !== "normal" && weights.size) {
      const x = map.wrapX ? ((area.anchors.construction.x % map.width) + map.width) % map.width : area.anchors.construction.x;
      const y = area.anchors.construction.y;
      const index = Math.floor(y / map.gridSize) * (map.width / map.gridSize) + Math.floor(x / map.gridSize);
      const anchorId = x >= 0 && y >= 0 && x < map.width && y < map.height ? map.areaIds[index] : undefined;
      const target = anchorId !== undefined && weights.has(anchorId) ? anchorId
        : [...weights].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
      if (types.has(target)) throw new Error(`多个城市、首都或港口合并到地块 ${target}，请先明确保留的城市类型。`);
      types.set(target, area.type);
    }
    if (++processed % 256 === 0) yield;
  }
  for (const [id, total] of totals) {
    if (Math.abs(total.tax) > 9999 || total.industry < 0 || total.industry > 9999) {
      throw new Error(`地块 ${id} 合并后的收入超出支持范围，请先调整收入或减少合并范围。`);
    }
    if (++processed % 512 === 0) yield;
  }
  for (const [id, total] of totals) {
    const area = map.areas[id];
    if (area) {
      Object.assign(area, total);
      area.resourceYields = resources.get(id) ?? {};
      area.resourceEdits = [...(resourceEdits.get(id) ?? [])];
      area.type = types.get(id) ?? "normal";
      const fields = [...(edits.get(id) ?? [])];
      if (fields.length) area.economyEdited = fields;
      else delete area.economyEdited;
    }
    if (++processed % 256 === 0) yield;
  }
}
