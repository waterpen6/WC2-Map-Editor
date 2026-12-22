import { mapContentLayer, nativeVisualBaseline, nativeVisualTransform, PackedRTree,
  type MapDocument, type Point } from '@wc2/domain';
import { readNativeAtlasFrames, unchangedNativeAreaIds, withNativeArtworkImage } from '@wc2/runtime-assets';

const PRECISION = 1e-4;
type Segment = { start: Point; end: Point };

function shapesByArea(layers: MapDocument['visualLayers']): Map<number, Point[][]> {
  const shapes = new Map<number, Point[][]>();
  for (const shape of mapContentLayer({ visualLayers: layers })?.vectorAreaShapes ?? []) {
    const loops = shapes.get(shape.areaId) ?? [];
    loops.push(...shape.loops); shapes.set(shape.areaId, loops);
  }
  return shapes;
}



function zeroSegments(loops: Point[][]): Segment[] | null {
  if (!loops.length) return null;
  const segments: Segment[] = [];
  for (const loop of loops) {
    if (!loop.length) continue;
    const origin = loop[0]!;
    const farthest = (from: Point) => loop.reduce((best, p) => Math.hypot(p.x-from.x, p.y-from.y)
      > Math.hypot(best.x-from.x, best.y-from.y) ? p : best, from);
    let start = farthest(origin), end = farthest(start);
    const length = Math.hypot(end.x-start.x, end.y-start.y);
    if (length > PRECISION && loop.some(p => Math.abs((p.x-start.x)*(end.y-start.y)
      - (end.x-start.x)*(p.y-start.y)) / length > PRECISION)) return null;
    if (start.x > end.x || start.x === end.x && start.y > end.y) [start, end] = [end, start];
    segments.push({ start, end });
  }
  return segments.length ? segments : null;
}

function sameSegments(a: Segment[], b: Segment[]): boolean {
  if (a.length !== b.length) return false;
  const remaining = new Set(b);
  const near = (p: Point, q: Point) => Math.hypot(p.x-q.x, p.y-q.y) <= PRECISION;
  for (const segment of a) {
    const match = [...remaining].find(other => near(segment.start, other.start) && near(segment.end, other.end)
      || near(segment.start, other.end) && near(segment.end, other.start));
    if (!match) return false;
    remaining.delete(match);
  }
  return true;
}

 
export async function existingZeroAreaFrames(map: MapDocument): Promise<Set<number>> {
  const source = map.nativeVisuals!;
  const originalShapes = shapesByArea(nativeVisualBaseline(source).visualLayers as MapDocument['visualLayers']);
  const candidates = [...originalShapes].flatMap(([id, loops]) => {
    const segments = zeroSegments(loops);
    if (!segments) return [];
    const p = segments[0]!.start;
    return [{ bounds: { x: p.x-PRECISION, y: p.y-PRECISION, width: PRECISION*2, height: PRECISION*2 }, value: { id, segments } }];
  });
  const tree = new PackedRTree(candidates);
  const frames = readNativeAtlasFrames(source), mapping = unchangedNativeAreaIds(map), result = new Set<number>();
  const transform = nativeVisualTransform(map);
  const empty = new Map<number, boolean>();
  for (const [id, loops] of shapesByArea(map.visualLayers)) {
    
    const normalized = loops.map(loop => loop.map(p => ({ x: (p.x-transform.offsetX)/transform.scaleX,
      y: (p.y-transform.offsetY)/transform.scaleY })));
    const segments = zeroSegments(normalized);
    if (!segments) continue;
    const before = mapping.get(id);
    let original: number | undefined;
    if (before !== undefined && !originalShapes.has(before)) original = before;
    else {
      
      
      const matches = new Set<number>();
      for (const segment of segments) for (const p of [segment.start, segment.end]) {
        for (const candidate of tree.search({ x:p.x-PRECISION, y:p.y-PRECISION, width:PRECISION*2, height:PRECISION*2 })) {
          if (sameSegments(segments, candidate.segments)) matches.add(candidate.id);
        }
      }
      if (before !== undefined && matches.has(before)) original = before;
      else if (matches.size === 1) original = matches.values().next().value;
    }
    const frame = original === undefined ? undefined : frames.get(original);
    if (!frame) continue;
    if (!empty.has(frame.id)) {
      const file = source.files.find(file => file.name === frame.file)!;
      await withNativeArtworkImage(file, image => {
        const density = file.name.includes('@2x') ? 2 : 1;
        if ((frame.x+frame.width)*density > image.width || (frame.y+frame.height)*density > image.height) {
          throw new Error(`原图集地块越界：${id}`);
        }
        const left = Math.floor(frame.x*density), top = Math.floor(frame.y*density);
        const width = Math.ceil((frame.x+frame.width)*density)-left, height = Math.ceil((frame.y+frame.height)*density)-top;
        const canvas = new OffscreenCanvas(width, height);
        try {
          const context = canvas.getContext('2d', { willReadFrequently: true })!;
          context.drawImage(image, -left, -top);
          const pixels = context.getImageData(0, 0, width, height).data;
          let covered = false;
          for (let p=3; p<pixels.length; p+=4) if (pixels[p]) { covered=true; break; }
          empty.set(frame.id, !covered);
        } finally { canvas.width=canvas.height=0; }
      });
    }
    if (empty.get(frame.id)) result.add(id);
  }
  return result;
}
