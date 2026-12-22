import { mapContentLayer, nativeVisualBaseline, nativeVisualTransform, type MapDocument, type NativeVisualSource } from "@wc2/domain";
import type { PackItem } from "./atlas-packer";
import { isNativeArtworkSnapshot } from "./native-artwork-snapshot";

export interface NativeAtlasFrame extends PackItem { file: string; x: number; y: number }
const identities = new WeakMap<MapDocument, { source: NativeVisualSource; ids: Int16Array; mapping: Map<number, number> }>();
const sourceFrames = new WeakMap<NativeVisualSource, Map<number, NativeAtlasFrame>>();

export function seedNativeAtlasFrames(source: NativeVisualSource, frames: Map<number, NativeAtlasFrame>): void {
  sourceFrames.set(source, frames);
}

export function unchangedNativeAreaIds(map: MapDocument): Map<number, number> {
  const source = map.nativeVisuals!;
  const transform = nativeVisualTransform(map);
  if (transform.scaleX !== 1 || transform.scaleY !== 1 || map.gridSize !== source.gridSize
    || transform.offsetX % map.gridSize || transform.offsetY % map.gridSize) return new Map();
  const cached = identities.get(map);
  if (cached?.source === source && (isNativeArtworkSnapshot(map)
    || cached.ids.length === map.areaIds.length && cached.ids.every((id, i) => id === map.areaIds[i]))) return cached.mapping;
  const forward = new Map<number, number>(), reverse = new Map<number, number>(), changed = new Set<number>();
  const sourceColumns = source.width / source.gridSize, columns = map.width / map.gridSize;
  const rows = map.height / map.gridSize, ox = transform.offsetX / map.gridSize, oy = transform.offsetY / map.gridSize;
  const record = (current: number, original: number): void => {
    if (forward.has(current) && forward.get(current) !== original) changed.add(current);
    if (reverse.has(original) && reverse.get(original) !== current) { changed.add(current); changed.add(reverse.get(original)!); }
    forward.set(current, original); reverse.set(original, current);
  };
  for (let i = 0; i < source.areaIds.length; i++) {
    const x = i % sourceColumns + ox, y = Math.floor(i / sourceColumns) + oy;
    record(x < 0 || y < 0 || x >= columns || y >= rows ? -1 : map.areaIds[y * columns + x]!, source.areaIds[i]!);
  }
  for (let i = 0; i < map.areaIds.length; i++) {
    const x = i % columns - ox, y = Math.floor(i / columns) - oy;
    if (x < 0 || y < 0 || x >= sourceColumns || y >= source.height / source.gridSize) record(map.areaIds[i]!, -1);
  }
  const mapping = new Map([...forward].filter(([current, original]) => current >= 0 && original >= 0 && !changed.has(current) && reverse.get(original) === current));
  identities.set(map, { source, ids: map.areaIds.slice(), mapping });
  return mapping;
}

export function retainedNativeAtlasFrames(map: MapDocument): Map<number, NativeAtlasFrame> {
  const frames = new Map<number, NativeAtlasFrame>(), original = readNativeAtlasFrames(map.nativeVisuals!);
  const shapes = (layers: MapDocument['visualLayers']) => {
    const result = new Map<number, unknown[]>();
    for (const shape of mapContentLayer({visualLayers: layers})?.vectorAreaShapes ?? []) {
      const group = result.get(shape.areaId) ?? []; group.push(shape.loops); result.set(shape.areaId, group);
    }
    return result;
  };
  const currentShapes = shapes(map.visualLayers);
  const sourceShapes = shapes(nativeVisualBaseline(map.nativeVisuals!).visualLayers as MapDocument['visualLayers']);
  for (const [current, before] of unchangedNativeAreaIds(map)) {
    if (JSON.stringify(currentShapes.get(current) ?? []) !== JSON.stringify(sourceShapes.get(before) ?? [])) continue;
    const frame = original.get(before);
    if (frame) frames.set(current, { ...frame, id: current });
  }
  return frames;
}

export function readNativeAtlasFrames(source: NativeVisualSource): Map<number, NativeAtlasFrame> {
  const cached = sourceFrames.get(source);
  if (cached) return cached;
  const result = new Map<number, NativeAtlasFrame>();
  const pages = source.files.filter(file => new RegExp(`^m${source.mapId}_zone[0-9]+(?:_[0-9]+)?\\.xml$`).test(file.name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  for (const file of pages) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.data).replace(/<\?xml[^>]*\?>/g, "");
    const xml = new DOMParser().parseFromString(`<atlas>${text}</atlas>`, "application/xml");
    if (xml.querySelector("parsererror")) throw new Error(`Invalid native atlas ${file.name}`);
    const texture = xml.querySelector("Texture")?.getAttribute("name");
    if (!texture || !source.files.some(file => file.name === texture)) throw new Error(`Missing native atlas texture ${texture}`);
    for (const element of xml.querySelectorAll("Image")) {
      const id = Number(element.getAttribute("name")?.split(".")[0]);
      const number = (key: string, fallback?: number): number => {
        const value = element.getAttribute(key), n = value === null ? fallback : Number(value);
        if (n === undefined || !Number.isFinite(n)) throw new Error(`Invalid native atlas ${file.name}: ${key}`);
        return n;
      };
      if (!Number.isInteger(id) || id < 0) throw new Error(`Invalid native atlas area ${file.name}`);
      const frame = { id, file: texture, x: number("x"), y: number("y"), width: number("w"), height: number("h"),
        refx: number("refx", 0), refy: number("refy", 0), renderScale: number("scale", 1) };
      if (frame.width <= 0 || frame.height <= 0 || frame.renderScale <= 0 || frame.x < 0 || frame.y < 0) throw new Error(`Invalid native atlas dimensions ${file.name}`);
      
      if (!result.has(id)) result.set(id, frame);
    }
  }
  sourceFrames.set(source, result);
  return result;
}
