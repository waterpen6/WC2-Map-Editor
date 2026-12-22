import { MAX_AREA_TAX, MIN_AREA_TAX, ValueChangeCommand, type MapArea, type MapDocument } from "@wc2/domain";

export interface IncomeRange { min: number; max: number }
export interface AreaEconomyRanges { tax?: IncomeRange; industry?: IncomeRange }
type IncomeState = Pick<MapArea, "tax" | "industry" | "economyEdited"> & { id: number };

export function economyRangeError(ranges: AreaEconomyRanges): string | null {
  if (!ranges.tax && !ranges.industry) return "请至少选择金钱或工业一项。";
  for (const field of ["tax", "industry"] as const) {
    const range = ranges[field];
    if (!range) continue;
    const minimum = field === "tax" ? MIN_AREA_TAX : 0;
    const name = field === "tax" ? "金钱" : "工业";
    if (!Number.isInteger(range.min) || !Number.isInteger(range.max)
      || range.min < minimum || range.max > MAX_AREA_TAX || range.min > range.max) {
      return `${name}范围须为 ${minimum}～${MAX_AREA_TAX} 的整数，且下限不能大于上限。`;
    }
  }
  return null;
}

export function createAreaEconomyAssignment(
  map: MapDocument, ids: readonly number[], ranges: AreaEconomyRanges,
  mapById: (id: number) => MapDocument | undefined
): ValueChangeCommand<IncomeState[]> {
  const error = economyRangeError(ranges);
  if (error) throw new Error(error);
  const targets = [...new Set(ids)];
  if (!targets.length) throw new Error("请至少选中一个参与赋值的地块。");
  const before = targets.map(id => {
    const area = map.areas[id];
    if (!area) throw new Error(`地块 ${id} 已不存在，请重新选择。`);
    return { id, tax: area.tax, industry: area.industry,
      ...(area.economyEdited ? { economyEdited: [...area.economyEdited] } : {}) };
  });
  
  const sample = (range: IncomeRange) => range.min + Math.floor(Math.random() * (range.max - range.min + 1));
  const fields = (["tax", "industry"] as const).filter(field => ranges[field]);
  const after = before.map(value => ({ ...value,
    ...(ranges.tax ? { tax: sample(ranges.tax) } : {}),
    ...(ranges.industry ? { industry: sample(ranges.industry) } : {}),
    economyEdited: [...new Set([...(value.economyEdited ?? []), ...fields])]
  }));
  const mapId = map.mapId;
  return new ValueChangeCommand<IncomeState[]>("自动赋值金钱与工业", before, after, values => {
    const target = mapById(mapId);
    if (!target) throw new Error("赋值对应的地图已不存在。");
    if (values.some(value => !target.areas[value.id])) throw new Error("赋值对应的地块已改变，请恢复地图后重试。");
    for (const { id, economyEdited, ...income } of values) {
      const area = { ...target.areas[id]!, ...income };
      if (economyEdited) area.economyEdited = [...economyEdited];
      else delete area.economyEdited;
      target.areas[id] = area;
    }
  });
}
