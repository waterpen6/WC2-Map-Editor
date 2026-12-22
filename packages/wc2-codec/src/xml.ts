import { XMLParser, XMLValidator } from "fast-xml-parser";
import { MAX_AREA_TAX, MIN_AREA_TAX, areaVisualTerrain, parseAreaEntryCosts, type AreaType, type MapDocument } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { parseAreaCombatBonus } from "@wc2/domain";
import { rewriteNativeXml } from "./xml-preservation";

interface ParsedNode {
  [key: string]: unknown;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseAttributeValue: false,
  trimValues: true
});

export function parseNativeAtlasAreaIds(xml: string, textureName: string): number[] {
  const invalid = (): never => { throw new Error(t("error.nativeVisualSourceInvalid")); };
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) invalid();
  const atlas = parser.parse(xml) as ParsedNode;
  const textures = records(atlas.Texture);
  if (textures.length !== 1 || textures[0]!.name !== textureName) invalid();
  const images = atlas.Images as ParsedNode | undefined;
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const image of records(images?.Image)) {
    const match = typeof image.name === "string" ? /^([0-9]+)\.png$/.exec(image.name) : null;
    if (!match) invalid();
    const id = Number(match![1]);
    if (!Number.isSafeInteger(id) || seen.has(id)) invalid();
    for (const key of ["x", "y", "w", "h"] as const) {
      const value = Number(image[key]);
      if (typeof image[key] !== "string" || !/^[0-9]+$/.test(image[key] as string)
        || !Number.isSafeInteger(value) || value < (key === "w" || key === "h" ? 1 : 0)) invalid();
    }
    if (Number(image.x) + Number(image.w) > 1024 || Number(image.y) + Number(image.h) > 1024) invalid();
    seen.add(id);
    ids.push(id);
  }
  if (ids.length === 0) invalid();
  return ids;
}

function records(value: unknown): ParsedNode[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).filter((item): item is ParsedNode => Boolean(item) && typeof item === "object");
}

function integer(value: unknown, fallback = 0): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function areaType(value: unknown): AreaType {
  const token = String(value ?? "normal").trim().toLowerCase();
  const text = token === "noemal city" ? "normal city" : token;
  return text === "capital" || text === "port" || text === "large city" || text === "normal city" ? text : "normal";
}

function sourceEconomyTypes(map: MapDocument): Map<number, string> {
  const xml = map.sourceXml?.economy;
  if (!xml) return new Map();
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error("原始地块收入 XML 损坏，已停止写入。");
  const root = (parser.parse(xml) as ParsedNode).areas as ParsedNode | undefined;
  return new Map(records(root?.area).filter(item => typeof item.type === "string")
    .map(item => [integer(item.id, -1), item.type as string]));
}

export function sourceAreaTypeTokens(map: MapDocument): Record<number, string> {
  const source = sourceEconomyTypes(map);
  const tokens: Record<number, string> = {};
  for (const area of Object.values(map.areas)) {
    if (area.economyEdited?.includes("type")) continue;
    const originals = [...new Set((area.sourceXmlIds ?? area.sourceAreaIds ?? [area.id])
      .map(id => source.get(id)).filter((value): value is string => value !== undefined))];
    if (!originals.some(value => value !== areaType(value))) continue;
    if (originals.length > 1) throw new Error(`地块 ${area.id} 合并了不同的 MOD 地块类型，来源已保留，请明确选择合并后的类型。`);
    const token = originals[0]!;
    if (area.type === areaType(token)) tokens[area.id] = token;
  }
  return tokens;
}

export function restoreSourceAreaTypeTokens(map: MapDocument, tokens: Record<number, string>): void {
  for (const [id, token] of Object.entries(tokens)) {
    if (!map.areas[Number(id)] || areaType(token) !== map.areas[Number(id)]!.type) {
      throw new Error(`来源地块类型 ${id} 与地图数据不一致。`);
    }
  }
  if (Object.keys(tokens).length === 0) return;
  map.sourceXml = { ...map.sourceXml, economy: rewriteNativeXml(map.sourceXml?.economy, "areas", "area",
    Object.values(map.areas).map(area => ({ id: area.id, sources: [area.id],
      attributes: { id: String(area.id), type: tokens[area.id] ?? area.type } }))) };
}

export function serializeAreaEconomy(map: MapDocument, canonicalTypes = false): string {
  const typeTokens = canonicalTypes ? {} : sourceAreaTypeTokens(map);
  const entries: Array<{ id: number; sources: number[]; attributes: Record<string, string> }> = [];
  for (const area of Object.values(map.areas).sort((left, right) => left.id - right.id)) {
    const movementCost = area.movementCost ?? 1;
    if (!Number.isInteger(movementCost) || movementCost < 1 || movementCost > 99) {
      throw new Error(t("error.codecAreaTaxXml", { message: `movementCost (${area.id}) must be an integer from 1 to 99` }));
    }
    const unitCapacity = area.unitCapacity ?? 4;
    if (!Number.isInteger(unitCapacity) || unitCapacity < 1 || unitCapacity > 4) {
      throw new Error(t("error.codecAreaTaxXml", { message: `unitCapacity (${area.id}) must be an integer from 1 to 4` }));
    }
    const entryCosts = Object.entries(parseAreaEntryCosts(area.entryCosts, area.id)).map(([from, cost]) => `${from}:${cost}`).join(",");
    entries.push({ id: area.id, sources: area.sourceXmlIds ?? area.sourceAreaIds ?? [area.id], attributes: {
      id: String(area.id), ...(area.name !== t("common.area", { id: area.id }) ? { name: area.name } : {}),
      type: typeTokens[area.id] ?? area.type, tax: String(area.tax), industry: String(area.industry),
      visualTerrain: areaVisualTerrain(area),
      movementCost: String(movementCost), unitCapacity: String(unitCapacity), entryCosts,
      attackBonus: String(parseAreaCombatBonus(area.attackBonus) ?? ""),
      defenseBonus: String(parseAreaCombatBonus(area.defenseBonus) ?? "")
    } });
  }
  return rewriteNativeXml(map.sourceXml?.economy, "areas", "area", entries);
}

export function applyAreaEconomyXml(map: MapDocument, xml: string): string[] {
  const warnings: string[] = [];
  let parsed: ParsedNode;
  try {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error("Invalid economy XML");
    parsed = parser.parse(xml) as ParsedNode;
  } catch (error) {
    throw new Error(t("error.codecAreaTaxXml", { message: error instanceof Error ? error.message : String(error) }));
  }
  const root = parsed.areas as ParsedNode | undefined;
  map.sourceXml = { ...map.sourceXml, economy: xml };
  for (const item of records(root?.area)) {
    const id = integer(item.id, -1);
    const area = map.areas[id];
    if (!area) {
      warnings.push(t("warning.codecEconomyArea", { id }));
      continue;
    }
    const movementCost = item.movementCost === undefined ? 1 : Number(item.movementCost);
    if (!Number.isInteger(movementCost) || movementCost < 1 || movementCost > 99) {
      throw new Error(t("error.codecAreaTaxXml", { message: `movementCost (${id}) must be an integer from 1 to 99` }));
    }
    area.movementCost = movementCost;
    if (item.visualTerrain !== undefined) {
      if (item.visualTerrain !== "land" && item.visualTerrain !== "sea") {
        throw new Error(t("error.codecAreaTaxXml", { message: `visualTerrain (${id}) must be land or sea` }));
      }
      area.visualTerrain = item.visualTerrain;
    }
    area.entryCosts = parseAreaEntryCosts(item.entryCosts, id);
    const unitCapacity = item.unitCapacity === undefined ? 4 : Number(item.unitCapacity);
    if (!Number.isInteger(unitCapacity) || unitCapacity < 1 || unitCapacity > 4) {
      throw new Error(t("error.codecAreaTaxXml", { message: `unitCapacity (${id}) must be an integer from 1 to 4` }));
    }
    area.unitCapacity = unitCapacity;
    area.attackBonus = parseAreaCombatBonus(item.attackBonus);
    area.defenseBonus = parseAreaCombatBonus(item.defenseBonus);
    area.sourceXmlIds = [id];
    if (typeof item.name === "string" && item.name.trim()) area.name = item.name.trim();
    area.type = areaType(item.type);
    area.tax = Math.max(MIN_AREA_TAX, Math.min(MAX_AREA_TAX, integer(item.tax)));
    area.industry = Math.max(0, Math.min(9999, integer(item.industry)));
  }
  return warnings;
}

export function applyNativeMapMetadataXml(map: MapDocument, xml: string): void {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error("地图属性 XML 无效");
  const parsed = parser.parse(xml) as ParsedNode;
  const root = parsed.mapmeta as ParsedNode | undefined;
  if (!root || Number(root.map) !== map.mapId) throw new Error("地图属性 XML 的地图编号不匹配");
  if (typeof root.name === "string" && root.name.trim()) map.name = root.name.trim();
  const resolve = (item: ParsedNode) => {
    const id = Number(item.id);
    if (!Number.isInteger(id) || !map.areas[id]) throw new Error(`地图属性引用不存在的地块 ${String(item.id)}`);
    return map.areas[id]!;
  };
  for (const item of records((root.landmarks as ParsedNode | undefined)?.area)) {
    const area = resolve(item);
    if (typeof item.name === "string" && item.name.trim()) area.name = item.name.trim();
    if (typeof item.key === "string" && item.key.trim()) area.tags = [...new Set([...area.tags, item.key.trim()])];
  }
  for (const group of records((root.groups as ParsedNode | undefined)?.group)) {
    const name = typeof group.name === "string" ? group.name : typeof group.key === "string" ? group.key : "";
    for (const item of records(group.area)) {
      const area = resolve(item);
      if (name) area.tags = [...new Set([...area.tags, name])];
    }
  }
}

export function serializeMapList(project: { maps: MapDocument[] }): string {
  const maps = [...project.maps].sort((left, right) => left.mapId - right.mapId);
  return rewriteNativeXml(maps.find(map => map.sourceXml?.mapList)?.sourceXml?.mapList, "maps", "map",
    maps.map(map => ({ id: map.mapId, sources: [map.roundtrip?.mapId ?? map.mapId], ...(map.sourceXml?.mapList ? { source: map.sourceXml.mapList } : {}), attributes: {
      id: String(map.mapId), name: map.name, width: String(map.width), height: String(map.height), areas: String(Object.keys(map.areas).length)
    } })));
}

export function parseMapList(xml: string): Map<number, string> {
  let parsed: ParsedNode;
  try {
    parsed = parser.parse(xml) as ParsedNode;
  } catch (error) {
    throw new Error(t("error.codecMapListXml", { message: error instanceof Error ? error.message : String(error) }));
  }
  const names = new Map<number, string>();
  const root = parsed.maps as ParsedNode | undefined;
  for (const item of records(root?.map)) {
    const id = integer(item.id, -1);
    if (id > 0) names.set(id, String(item.name ?? t("common.mapPrefix", { id })));
  }
  return names;
}
