import { t } from "@wc2/i18n";
import type { MapDocument } from "./types";

export type OneWayEdge = { from: number; to: number };

export type AreaLinkMode = "both" | "outbound" | "inbound" | "blocked";
export interface AreaLinkState {
  connected: boolean;
  blocked: boolean;
  direction: OneWayEdge | null;
}

function validateLinkEndpoints(map: MapDocument, from: number, to: number): void {
  if (!Number.isInteger(from) || !Number.isInteger(to) || !map.areas[from] || !map.areas[to]) {
    throw new Error("链接两端必须是当前地图中存在的地块。");
  }
  if (from === to) throw new Error("不能链接地块自身。");
}

export function areaLinkState(map: MapDocument, from: number, to: number): AreaLinkState {
  validateLinkEndpoints(map, from, to);
  const connected = map.adjacency[from]?.includes(to) === true
    && map.adjacency[to]?.includes(from) === true;
  return {
    connected,
    blocked: connected && map.blockedEdges.includes(`${Math.min(from, to)}:${Math.max(from, to)}`),
    direction: connected
      ? (map.oneWayEdges ?? []).find(edge => edge.from === from && edge.to === to || edge.from === to && edge.to === from) ?? null
      : null
  };
}

export function areaLinkMode(state: AreaLinkState, from: number): AreaLinkMode | null {
  return !state.connected ? null : state.blocked ? "blocked" : !state.direction ? "both"
    : state.direction.from === from ? "outbound" : "inbound";
}

export function areaLinkStateForMode(from: number, to: number, mode: AreaLinkMode | null): AreaLinkState {
  if (mode !== null && !["both", "outbound", "inbound", "blocked"].includes(mode)) throw new Error("链接关系无效。");
  return { connected: mode !== null, blocked: mode === "blocked",
    direction: mode === "outbound" ? { from, to } : mode === "inbound" ? { from: to, to: from } : null };
}

export function applyAreaLinkState(map: MapDocument, from: number, to: number, state: AreaLinkState): void {
  validateLinkEndpoints(map, from, to);
  const wasConnected = map.adjacency[from]?.includes(to) === true
    && map.adjacency[to]?.includes(from) === true;
  for (const [id, neighbor] of [[from, to], [to, from]] as const) {
    const row = (map.adjacency[id] ?? []).filter(value => value !== neighbor);
    if (state.connected) row.push(neighbor);
    map.adjacency[id] = row.sort((a, b) => a - b);
  }
  const key = `${Math.min(from, to)}:${Math.max(from, to)}`;
  map.blockedEdges = map.blockedEdges.filter(edge => edge !== key);
  if (state.connected && state.blocked) map.blockedEdges.push(key);
  map.blockedEdges.sort();
  map.oneWayEdges = (map.oneWayEdges ?? []).filter(edge => !(edge.from === from && edge.to === to || edge.from === to && edge.to === from));
  if (state.connected && state.direction) map.oneWayEdges.push({ ...state.direction });
  map.oneWayEdges.sort((a, b) => a.from - b.from || a.to - b.to);
  if (!state.connected || !wasConnected) {
    delete map.areas[to]!.entryCosts?.[from];
    delete map.areas[from]!.entryCosts?.[to];
  }
}

 
export function parseOneWayEdges(value: unknown, adjacency: MapDocument["adjacency"]): OneWayEdge[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(t("validation.invalid-adjacency"));
  const pairs = new Set<string>();
  return value.map(edge => {
    if (!edge || typeof edge !== "object" || Array.isArray(edge)) throw new Error(t("validation.invalid-adjacency"));
    const { from, to } = edge as OneWayEdge;
    const pair = `${Math.min(from, to)}:${Math.max(from, to)}`;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to
      || !adjacency[from]?.includes(to) || !adjacency[to]?.includes(from) || pairs.has(pair)) {
      throw new Error(t("validation.invalid-adjacency"));
    }
    pairs.add(pair);
    return { from, to };
  }).sort((a, b) => a.from - b.from || a.to - b.to);
}

 
export function remapMapPassages(map: Pick<MapDocument, "adjacency" | "blockedEdges" | "oneWayEdges">,
  resolve: (id: number) => number | undefined): { adjacency: MapDocument["adjacency"]; blockedEdges: string[]; oneWayEdges: OneWayEdge[] } {
  const blocked = new Set(map.blockedEdges);
  const forbidden = new Set((map.oneWayEdges ?? []).map(edge => `${edge.to}:${edge.from}`));
  const pairs = new Map<number, { left: number; right: number; mask: number }>();
  const adjacency: MapDocument["adjacency"] = {};
  for (const [sourceText, neighbors] of Object.entries(map.adjacency)) {
    const source = Number(sourceText), from = resolve(source);
    if (from === undefined) continue;
    adjacency[from] ??= [];
    for (const neighbor of neighbors) {
      const to = resolve(neighbor);
      if (to === undefined || to === from) continue;
      const left = Math.min(from, to), right = Math.max(from, to), key = left * 65536 + right;
      const pair = pairs.get(key) ?? { left, right, mask: 0 };
      if ((!blocked.size || !blocked.has(`${Math.min(source, neighbor)}:${Math.max(source, neighbor)}`))
        && (!forbidden.size || !forbidden.has(`${source}:${neighbor}`))) pair.mask |= from === left ? 1 : 2;
      pairs.set(key, pair);
    }
  }
  const result: { adjacency: MapDocument["adjacency"]; blockedEdges: string[]; oneWayEdges: OneWayEdge[] } = {
    adjacency, blockedEdges: [], oneWayEdges: []
  };
  for (const { left, right, mask } of pairs.values()) {
    (adjacency[left] ??= []).push(right);
    (adjacency[right] ??= []).push(left);
    if (mask === 0) result.blockedEdges.push(`${left}:${right}`);
    else if (mask === 1) result.oneWayEdges.push({ from: left, to: right });
    else if (mask === 2) result.oneWayEdges.push({ from: right, to: left });
  }
  result.blockedEdges.sort();
  for (const neighbors of Object.values(adjacency)) neighbors.sort((a, b) => a - b);
  result.oneWayEdges.sort((a, b) => a.from - b.from || a.to - b.to);
  return result;
}
export function parseAreaEntryCosts(value: unknown, targetId: number): Record<number, number> {
  if (value === undefined || value === "") return {};
  const entries: [string, unknown][] = typeof value === "string"
    ? value.split(",").map(part => {
      const pair = part.trim().split(":");
      if (pair.length !== 2 || !/^\d+$/.test(pair[1]!.trim())) throw new Error("方向行动力费用格式无效");
      return [pair[0]!.trim(), Number(pair[1])];
    })
    : value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : (() => { throw new Error("方向行动力费用必须为对象"); })();
  const result: Record<number, number> = {};
  for (const [key, cost] of entries) {
    const from = Number(key);
    if (!/^\d+$/.test(key) || !Number.isInteger(from) || from < 0 || from > 32766 || from === targetId
      || typeof cost !== "number" || !Number.isInteger(cost) || cost < 1 || cost > 99 || result[from] !== undefined) {
      throw new Error("方向行动力费用包含无效来源、重复来源或超出 1–99 的费用");
    }
    result[from] = cost;
  }
  return result;
}

export function mapEntryCosts(map: Pick<MapDocument, "areas">, resolve: (id: number) => number | undefined = id => id): Record<number, Record<number, number>> {
  const result: Record<number, Record<number, number>> = {};
  for (const area of Object.values(map.areas)) {
    const to = resolve(area.id);
    if (to === undefined) continue;
    for (const [source, cost] of Object.entries(area.entryCosts ?? {})) {
      const from = resolve(Number(source));
      if (from === undefined || from === to) continue;
      const row = result[to] ??= {};
      row[from] = Math.max(row[from] ?? 0, cost);
    }
  }
  return result;
}

export function applyMapEntryCosts(map: Pick<MapDocument, "areas">, costs: Record<number, Record<number, number>>): void {
  for (const area of Object.values(map.areas)) {
    const entries = Object.entries(costs[area.id] ?? {}).filter(([from]) => Number(from) !== area.id && map.areas[Number(from)]);
    if (area.entryCosts === undefined && entries.length === 0) continue;
    if (area.entryCosts && Object.keys(area.entryCosts).length === entries.length
      && entries.every(([from, cost]) => area.entryCosts![Number(from)] === cost)) continue;
    area.entryCosts = Object.fromEntries(entries);
  }
}
