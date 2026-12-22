import { areaVisualTerrain, MAX_NATIVE_AREA_COUNT, type MapDocument, type TerrainType, type TopologyPattern } from '@wc2/domain';

const MAGIC = 0x31545057;
export function encodeNativeTopology(map: MapDocument, terrain: TerrainType, pattern: TopologyPattern, count: number, seed: number): ArrayBuffer {
  if (!Number.isInteger(count) || count < 1) throw new Error('地块数量必须为正整数。');
  const buffer = new ArrayBuffer(36 + map.areaIds.length), view = new DataView(buffer);
  const kinds = new Uint8Array(MAX_NATIVE_AREA_COUNT);
  let retained = 0;
  for (const area of Object.values(map.areas)) {
    if (area.terrain === terrain) kinds[area.id] = areaVisualTerrain(area) === 'land' ? 1 : 2;
    else retained++;
  }
  [MAGIC, map.width / map.gridSize, map.height / map.gridSize, Number(map.wrapX), Number(pattern === 'voronoi'), Math.min(count, MAX_NATIVE_AREA_COUNT), MAX_NATIVE_AREA_COUNT - retained]
    .forEach((value, index) => view.setUint32(index * 4, value, true));
  view.setFloat64(28, seed, true);
  const cells = new Uint8Array(buffer, 36);
  for (let i = 0; i < cells.length; i++) cells[i] = map.areaIds[i]! < 0 ? 0 : kinds[map.areaIds[i]!]!;
  return buffer;
}

export function decodeNativeTopology(data: ArrayBuffer, cells: number): { groups: Int32Array; count: number } {
  if (data.byteLength !== 8 + cells * 4 || new DataView(data).getUint32(0, true) !== MAGIC) throw new Error('原生地块分区响应不完整。');
  return { count: new DataView(data).getUint32(4, true), groups: new Int32Array(data, 8) };
}
