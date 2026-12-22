import {
  MAX_NATIVE_AREA_ID,
  NATIVE_GRID_SIZE,
  assertMapDimensions,
  createArea,
  effectiveAdjacency,
  type MapArea,
  type MapDocument
} from "@wc2/domain";
import { t } from "@wc2/i18n";

const AREA_RECORD_SIZE = 44;
const LEGACY_NEIGHBOR_SLOTS = 16;
const ADJACENCY_RECORD_SIZE = 4 * (LEGACY_NEIGHBOR_SLOTS + 1);
const EXTENDED_ADJACENCY_MARKER = -2;

function createBuffer(size: number): { bytes: Uint8Array; view: DataView } {
  const bytes = new Uint8Array(size);
  return { bytes, view: new DataView(bytes.buffer) };
}

function dataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function readCount(bytes: Uint8Array, label: string, recordSize: number): { count: number; view: DataView } {
  if (bytes.byteLength < 4) throw new Error(t("error.codecFileShort", { label }));
  const view = dataView(bytes);
  const count = view.getInt32(0, true);
  if (count < 0 || count > MAX_NATIVE_AREA_ID + 1) throw new Error(t("error.codecAreaCount", { label, count }));
  const expected = 4 + count * recordSize;
  if (bytes.byteLength !== expected) throw new Error(t("error.codecFileLength", { label, expected }));
  return { count, view };
}

export function encodeAreaData(map: MapDocument): Uint8Array {
  const areas = Object.values(map.areas).sort((left, right) => left.id - right.id);
  const { bytes, view } = createBuffer(4 + areas.length * AREA_RECORD_SIZE);
  view.setInt32(0, areas.length, true);
  for (const area of areas) {
    const offset = 4 + area.id * AREA_RECORD_SIZE;
    view.setInt32(offset, Math.round(area.bounds.x), true);
    view.setInt32(offset + 4, Math.round(area.bounds.y), true);
    view.setInt32(offset + 8, Math.round(area.bounds.width), true);
    view.setInt32(offset + 12, Math.round(area.bounds.height), true);
    view.setInt32(offset + 16, Math.round(area.anchors.army.x), true);
    view.setInt32(offset + 20, Math.round(area.anchors.army.y), true);
    view.setInt32(offset + 24, Math.round(area.anchors.construction.x), true);
    view.setInt32(offset + 28, Math.round(area.anchors.construction.y), true);
    view.setInt32(offset + 32, Math.round(area.anchors.installation.x), true);
    view.setInt32(offset + 36, Math.round(area.anchors.installation.y), true);
    view.setInt32(offset + 40, area.terrain === "sea" ? 1 : 0, true);
  }
  return bytes;
}

export function decodeAreaData(bytes: Uint8Array): Record<number, MapArea> {
  const { count, view } = readCount(bytes, "area", AREA_RECORD_SIZE);
  const areas: Record<number, MapArea> = {};
  for (let id = 0; id < count; id += 1) {
    const offset = 4 + id * AREA_RECORD_SIZE;
    const bounds = {
      x: view.getInt32(offset, true),
      y: view.getInt32(offset + 4, true),
      width: view.getInt32(offset + 8, true),
      height: view.getInt32(offset + 12, true)
    };
    const area = createArea(id, {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2
    });
    area.bounds = bounds;
    area.anchors = {
      army: { x: view.getInt32(offset + 16, true), y: view.getInt32(offset + 20, true) },
      construction: { x: view.getInt32(offset + 24, true), y: view.getInt32(offset + 28, true) },
      installation: { x: view.getInt32(offset + 32, true), y: view.getInt32(offset + 36, true) }
    };
    area.terrain = view.getInt32(offset + 40, true) === 1 ? "sea" : "land";
    areas[id] = area;
  }
  return areas;
}

export function encodeAreaMark(map: MapDocument): Uint8Array {
  const width = map.width / map.gridSize;
  const height = map.height / map.gridSize;
  const { bytes, view } = createBuffer(8 + map.areaIds.length * 2);
  view.setInt32(0, width, true);
  view.setInt32(4, height, true);
  for (let index = 0; index < map.areaIds.length; index += 1) {
    view.setInt16(8 + index * 2, map.areaIds[index] ?? -1, true);
  }
  return bytes;
}

export function decodeAreaMark(bytes: Uint8Array): {
  width: number;
  height: number;
  areaIds: Int16Array;
} {
  if (bytes.byteLength < 8) throw new Error(t("error.codecMarkShort"));
  const view = dataView(bytes);
  const gridWidth = view.getInt32(0, true);
  const gridHeight = view.getInt32(4, true);
  if (gridWidth <= 0 || gridHeight <= 0) throw new Error(t("error.codecMarkGrid"));
  const cellCount = gridWidth * gridHeight;
  if (!Number.isSafeInteger(cellCount)) throw new Error(t("error.codecMarkOverflow"));
  assertMapDimensions(gridWidth * NATIVE_GRID_SIZE, gridHeight * NATIVE_GRID_SIZE);
  const expected = 8 + cellCount * 2;
  if (bytes.byteLength !== expected) throw new Error(t("error.codecFileLength", { label: "areamark", expected }));
  const areaIds = new Int16Array(cellCount);
  for (let index = 0; index < cellCount; index += 1) areaIds[index] = view.getInt16(8 + index * 2, true);
  return { width: gridWidth * NATIVE_GRID_SIZE, height: gridHeight * NATIVE_GRID_SIZE, areaIds };
}

export function encodeAdjacency(map: MapDocument): Uint8Array {
  const areaCount = Object.keys(map.areas).length;
  const adjacency = effectiveAdjacency(map);
  let total = 0;
  let extended = false;
  for (let areaId = 0; areaId < areaCount; areaId += 1) {
    const neighbors = adjacency[areaId];
    if (!map.areas[areaId] || !neighbors) throw new Error(t("validation.invalid-adjacency"));
    const unique = new Set<number>();
    for (const neighbor of neighbors) {
      if (!Number.isInteger(neighbor) || neighbor < 0 || neighbor >= areaCount
        || neighbor === areaId || unique.has(neighbor)) {
        throw new Error(t("error.codecNeighbor", { id: areaId, neighbor }));
      }
      unique.add(neighbor);
    }
    total += neighbors.length;
    extended ||= neighbors.length > LEGACY_NEIGHBOR_SLOTS;
  }
  if (total > 0x7fffffff) throw new Error(t("error.codecAdjacencyOverflow"));
  const { bytes, view } = createBuffer(extended
    ? 4 * (areaCount + total + 4)
    : 4 + areaCount * ADJACENCY_RECORD_SIZE);
  if (extended) {
    view.setInt32(0, EXTENDED_ADJACENCY_MARKER, true);
    view.setInt32(4, areaCount, true);
    view.setInt32(8, total, true);
    let cursor = 0;
    view.setInt32(12, 0, true);
    for (let id = 0; id < areaCount; id += 1) {
      for (const neighbor of adjacency[id]!) {
        view.setInt32(4 * (areaCount + 4 + cursor++), neighbor, true);
      }
      view.setInt32(4 * (id + 4), cursor, true);
    }
    return bytes;
  }
  view.setInt32(0, areaCount, true);
  for (let areaId = 0; areaId < areaCount; areaId += 1) {
    const neighbors = adjacency[areaId]!;
    const offset = 4 + areaId * ADJACENCY_RECORD_SIZE;
    view.setInt32(offset, neighbors.length, true);
    for (let index = 0; index < LEGACY_NEIGHBOR_SLOTS; index += 1) {
      view.setInt32(offset + 4 + index * 4, neighbors[index] ?? -1, true);
    }
  }
  return bytes;
}

export function decodeAdjacency(bytes: Uint8Array, expectedAreaCount?: number): Record<number, number[]> {
  if (bytes.byteLength < 4) throw new Error(t("error.codecFileShort", { label: "adjion" }));
  const view = dataView(bytes);
  const extended = view.getInt32(0, true) === EXTENDED_ADJACENCY_MARKER;
  if (extended && bytes.byteLength < 16) throw new Error(t("error.codecFileShort", { label: "adjion" }));
  const count = extended ? view.getInt32(4, true) : readCount(bytes, "adjion", ADJACENCY_RECORD_SIZE).count;
  if (count < 0 || count > MAX_NATIVE_AREA_ID + 1) {
    throw new Error(t("error.codecAreaCount", { label: "adjion", count }));
  }
  const totalEdges = extended ? view.getInt32(8, true) : 0;
  const valuesOffset = 4 * (count + 4);
  if (extended && (totalEdges < 0 || bytes.byteLength !== valuesOffset + totalEdges * 4
    || view.getInt32(12, true) !== 0 || view.getInt32(12 + count * 4, true) !== totalEdges)) {
    throw new Error(t("error.codecAdjacencyOffsets"));
  }
  if (expectedAreaCount !== undefined && count !== expectedAreaCount) {
    throw new Error(t("error.codecAdjacencyCount", { actual: count, expected: expectedAreaCount }));
  }
  const adjacency: Record<number, number[]> = {};
  for (let id = 0; id < count; id += 1) {
    const start = extended ? view.getInt32(12 + id * 4, true) : 0;
    const end = extended ? view.getInt32(16 + id * 4, true) : 0;
    if (extended && (start < 0 || end < start || end > totalEdges)) {
      throw new Error(t("error.codecAdjacencyOffsets"));
    }
    const offset = extended ? valuesOffset + start * 4 - 4 : 4 + id * ADJACENCY_RECORD_SIZE;
    const total = extended ? end - start : view.getInt32(offset, true);
    if (total < 0 || total > (extended ? Math.max(0, count - 1) : LEGACY_NEIGHBOR_SLOTS)) {
      throw new Error(t("error.codecNeighborCount", { id, count: total }));
    }
    const neighbors = new Set<number>();
    for (let index = 0; index < total; index += 1) {
      const neighbor = view.getInt32(offset + 4 + index * 4, true);
      if (neighbor < 0 || neighbor >= count || neighbor === id || (extended && neighbors.has(neighbor))) {
        throw new Error(t("error.codecNeighbor", { id, neighbor }));
      }
      neighbors.add(neighbor);
    }
    adjacency[id] = [...neighbors].sort((left, right) => left - right);
  }
  return adjacency;
}
