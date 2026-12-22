import { MAX_PROJECT_MAPS, type Point } from '@wc2/domain';
import type JSZip from 'jszip';
import type { ArchivedMap, ArchivedProject } from './types';
import { PROJECT_ARCHIVE_LIMITS } from './limits';
import type { StreamingArchiveWriter } from './streaming-archive';

const CHUNK_POINTS = 1024 * 1024;
const POINT_BYTES = 16;
type ObjectValue = Record<string, unknown>;
interface PointRange { offset: number; count: number }
interface GeometryStorage { version: 1; encoding: 'float64-le'; pointCount: number; files: string[] }

function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('地图坐标存储结构无效。');
  return value as ObjectValue;
}

 
function* pointSlots(layers: unknown): Generator<{ owner: ObjectValue | unknown[]; key: string | number }> {
  if (!Array.isArray(layers)) return;
  for (const raw of layers) {
    const layer = object(raw);
    if (layer.kind === 'map') {
      if (Array.isArray(layer.vectorBoundaries)) for (const raw of layer.vectorBoundaries) {
        yield { owner: object(raw), key: 'points' };
      }
      if (Array.isArray(layer.vectorAreaShapes)) for (const raw of layer.vectorAreaShapes) {
        const loops = object(raw).loops;
        if (Array.isArray(loops)) for (let i = 0; i < loops.length; i++) yield { owner: loops, key: i };
      }
    } else if ((layer.kind === 'linework' || layer.kind === 'paint') && Array.isArray(layer.strokes)) {
      for (const raw of layer.strokes) yield { owner: object(raw), key: 'points' };
    }
  }
}

export function geometryPointCount(map: ArchivedMap): number {
  let count = 0;
  for (const { owner, key } of pointSlots(map.visualLayers)) {
    const points = (owner as ObjectValue)[key];
    if (Array.isArray(points)) count += points.length;
  }
  return count;
}

function copyLayerContainers(map: ArchivedMap) {
  return map.visualLayers.map(layer => layer.kind === 'map' ? { ...layer,
    vectorBoundaries: layer.vectorBoundaries.map(boundary => ({ ...boundary })),
    vectorAreaShapes: layer.vectorAreaShapes.map(shape => ({ ...shape, loops: [...shape.loops] })) }
    : layer.kind === 'linework' || layer.kind === 'paint'
      ? { ...layer, strokes: layer.strokes.map(stroke => ({ ...stroke })) } : layer);
}

export async function archiveGeometry(map: ArchivedMap, zip: StreamingArchiveWriter, pack: boolean): Promise<unknown> {
  const pointCount = geometryPointCount(map);
  if (!pack || pointCount === 0) return map;
  if (!Number.isSafeInteger(pointCount) || pointCount * POINT_BYTES > PROJECT_ARCHIVE_LIMITS.maxTotalUncompressedBytes) {
    throw new Error('地图坐标数据超过工程容量限制。');
  }
  
  const layers = copyLayerContainers(map);
  const storage: GeometryStorage = { version: 1, encoding: 'float64-le', pointCount, files: [] };
  let offset = 0, used = 0;
  let bytes = new Uint8Array(Math.min(CHUNK_POINTS, pointCount) * POINT_BYTES);
  let view = new DataView(bytes.buffer);
  for (const { owner, key } of pointSlots(layers)) {
    const points = (owner as ObjectValue)[key] as Point[];
    if (points.length === 0) continue;
    const range: PointRange = { offset, count: points.length };
    for (const point of points) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || Object.keys(point).some(key => key !== 'x' && key !== 'y')) {
        throw new Error('地图坐标无效或包含不能丢弃的扩展字段。');
      }
      view.setFloat64(used * POINT_BYTES, point.x, true);
      view.setFloat64(used * POINT_BYTES + 8, point.y, true);
      used++; offset++;
      if (used * POINT_BYTES === bytes.length) {
        const file = `maps/${map.mapId}/geometry/points-${storage.files.length}.f64`;
        await zip.add(file, bytes);
        storage.files.push(file);
        bytes = new Uint8Array(Math.min(CHUNK_POINTS, pointCount - offset) * POINT_BYTES);
        view = new DataView(bytes.buffer);
        used = 0;
      }
    }
    (owner as ObjectValue)[key] = range;
  }
  return { ...map, visualLayers: layers, geometryStorage: storage };
}

export function shouldPackGeometry(project: ArchivedProject): boolean {
  const encoder = new TextEncoder();
  const maps = project.maps.map(map => {
    const visualLayers = copyLayerContainers(map);
    for (const { owner, key } of pointSlots(visualLayers)) (owner as ObjectValue)[key] = [];
    return { ...map, visualLayers };
  });
  let bytes = encoder.encode(JSON.stringify({ ...project, maps })).byteLength + 1;
  
  
  for (const map of project.maps) for (const { owner, key } of pointSlots(map.visualLayers)) {
    const points = (owner as ObjectValue)[key] as Point[];
    for (let offset = 0; offset < points.length; offset += 4096) {
      bytes += encoder.encode(JSON.stringify(points.slice(offset, offset + 4096))).byteLength - 2 + (offset > 0 ? 1 : 0);
      if (bytes > PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes) return true;
    }
  }
  return bytes > PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes;
}

 
export async function restoreArchiveGeometry(project: unknown, zip: JSZip): Promise<Set<string>> {
  const files = new Set<string>();
  const maps = object(project).maps;
  if (!Array.isArray(maps)) return files;
  if (maps.length > MAX_PROJECT_MAPS) throw new Error('工程地图数量超过限制。');
  let geometryBytes = 0;
  for (const raw of maps) {
    const map = object(raw), value = map.geometryStorage;
    if (value === undefined) {
      for (const { owner, key } of pointSlots(map.visualLayers)) {
        const points = (owner as ObjectValue)[key];
        if (points !== undefined && !Array.isArray(points)) throw new Error('地图坐标引用缺少存储描述。');
      }
      continue;
    }
    const storage = object(value);
    if (Object.keys(storage).some(key => !['version', 'encoding', 'pointCount', 'files'].includes(key))
      || storage.version !== 1 || storage.encoding !== 'float64-le'
      || !Number.isSafeInteger(storage.pointCount) || (storage.pointCount as number) <= 0
      || (storage.pointCount as number) * POINT_BYTES > PROJECT_ARCHIVE_LIMITS.maxTotalUncompressedBytes
      || !Array.isArray(storage.files) || storage.files.length !== Math.ceil((storage.pointCount as number) / CHUNK_POINTS)) {
      throw new Error('地图坐标存储版本、长度或文件清单无效。');
    }
    const total = storage.pointCount as number;
    geometryBytes += total * POINT_BYTES;
    if (geometryBytes > PROJECT_ARCHIVE_LIMITS.maxTotalUncompressedBytes) throw new Error('地图坐标总容量超过限制。');
    const chunkFiles = storage.files as string[];
    for (let i = 0; i < chunkFiles.length; i++) {
      const file = chunkFiles[i]!;
      if (file !== `maps/${map.mapId}/geometry/points-${i}.f64` || !zip.file(file) || files.has(file)) throw new Error('地图坐标分块缺失、重复或路径无效。');
      files.add(file);
    }
    const ranges: PointRange[] = [];
    for (const { owner, key } of pointSlots(map.visualLayers)) {
      const value = (owner as ObjectValue)[key];
      if (Array.isArray(value) || value === undefined) continue;
      const range = object(value), offset = range.offset as number, count = range.count as number;
      if (Object.keys(range).length !== 2 || !Number.isSafeInteger(offset) || !Number.isSafeInteger(count)
        || offset < 0 || count < 0 || offset + count > total) throw new Error('地图坐标引用越界。');
      if (count > 0) ranges.push({ offset, count });
    }
    ranges.sort((a, b) => a.offset - b.offset);
    let previousEnd = 0;
    for (const range of ranges) {
      if (range.offset < previousEnd) throw new Error('地图坐标引用重叠。');
      previousEnd = range.offset + range.count;
    }
    let cachedIndex = -1, data: DataView | undefined;
    const checked = new Set<number>();
    const readChunk = async (index: number): Promise<DataView> => {
      if (cachedIndex === index) return data!;
      const bytes = await zip.file(chunkFiles[index]!)!.async('uint8array');
      const expected = Math.min(CHUNK_POINTS, total - index * CHUNK_POINTS) * POINT_BYTES;
      if (bytes.byteLength !== expected) throw new Error('地图坐标分块长度不一致。');
      data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      cachedIndex = index;
      
      for (let i = 0; i < bytes.byteLength; i += 8) if (!Number.isFinite(data.getFloat64(i, true))) throw new Error('地图坐标包含非有限数值。');
      checked.add(index);
      return data;
    };
    for (const { owner, key } of pointSlots(map.visualLayers)) {
      const value = (owner as ObjectValue)[key];
      if (Array.isArray(value) || value === undefined) continue;
      const range = object(value), offset = range.offset as number, count = range.count as number;
      const points: Point[] = new Array(count);
      for (let i = 0; i < count;) {
        const absolute = offset + i, index = Math.floor(absolute / CHUNK_POINTS);
        const chunk = await readChunk(index), local = absolute % CHUNK_POINTS;
        const length = Math.min(count - i, CHUNK_POINTS - local);
        for (let j = 0; j < length; j++) points[i + j] = {
          x: chunk.getFloat64((local + j) * POINT_BYTES, true), y: chunk.getFloat64((local + j) * POINT_BYTES + 8, true)
        };
        i += length;
      }
      (owner as ObjectValue)[key] = points;
    }
    
    for (let i = 0; i < chunkFiles.length; i++) if (!checked.has(i)) await readChunk(i);
    delete map.geometryStorage;
  }
  return files;
}
