import type { MapDocument, MapProject } from '@wc2/domain';
import type {
  TransferableMapContentVisualLayer, TransferableMapProject, TransferableMapVisualLayer,
  TransferablePaintVisualLayer, TransferableLineworkVisualLayer
} from './project-worker-snapshot';

interface BufferView { buffer: number; byteOffset: number; length: number }
type PointLayer<Layer extends TransferablePaintVisualLayer | TransferableLineworkVisualLayer, Points> =
  Omit<Layer, 'strokes'> & { strokes: Array<Omit<Layer['strokes'][number], 'points'> & { points: Points }> };
type ContentLayer<Points> = Omit<TransferableMapContentVisualLayer, 'vectorBoundaries' | 'vectorAreaShapes'> & {
  vectorBoundaries: Array<Omit<TransferableMapContentVisualLayer['vectorBoundaries'][number], 'points'> & { points: Points }>;
  vectorAreaShapes: Array<Omit<TransferableMapContentVisualLayer['vectorAreaShapes'][number], 'loops'> & { loops: Points[] }>;
};
type VisualLayer<Points> = Exclude<TransferableMapVisualLayer, TransferableMapContentVisualLayer | TransferablePaintVisualLayer | TransferableLineworkVisualLayer>
  | ContentLayer<Points> | PointLayer<TransferablePaintVisualLayer, Points> | PointLayer<TransferableLineworkVisualLayer, Points>;
type ProjectArrays<Grid, Points> = Omit<MapProject, 'maps'> & {
  maps: Array<Omit<MapDocument, 'areaIds' | 'visualLayers'> & { areaIds: Grid; visualLayers: VisualLayer<Points>[] }>;
};

export interface BinaryAutosaveProject {
  project: ProjectArrays<BufferView, BufferView>;
  buffers: Blob[];
}

function mapArrays<SG, SP, TG, TP>(project: ProjectArrays<SG, SP>, grid: (value: SG) => TG, points: (value: SP) => TP): ProjectArrays<TG, TP> {
  return { ...project, maps: project.maps.map(map => ({
    ...map, areaIds: grid(map.areaIds),
    visualLayers: map.visualLayers.map((layer): VisualLayer<TP> => {
      if (layer.kind === 'map') return {
        ...layer,
        vectorBoundaries: layer.vectorBoundaries.map(boundary => ({ ...boundary, points: points(boundary.points) })),
        vectorAreaShapes: layer.vectorAreaShapes.map(shape => ({ ...shape, loops: shape.loops.map(points) }))
      };
      if (layer.kind === 'paint') return {
        ...layer, strokes: layer.strokes.map(stroke => ({ ...stroke, points: points(stroke.points) }))
      };
      if (layer.kind === 'linework') return {
        ...layer, strokes: layer.strokes.map(stroke => ({ ...stroke, points: points(stroke.points) }))
      };
      return layer;
    })
  })) };
}

export function encodeAutosaveBuffers(project: TransferableMapProject): BinaryAutosaveProject {
  const buffers: Blob[] = [];
  const ids = new Map<ArrayBufferLike, number>();
  const encode = (value: Int16Array | Float64Array): BufferView => {
    let buffer = ids.get(value.buffer);
    if (buffer === undefined) {
      buffer = buffers.length;
      
      
      buffers.push(new Blob([value.buffer as ArrayBuffer]));
      ids.set(value.buffer, buffer);
    }
    return { buffer, byteOffset: value.byteOffset, length: value.length };
  };
  return { project: mapArrays(project, encode, encode), buffers };
}

export async function decodeAutosaveBuffers(record: BinaryAutosaveProject): Promise<TransferableMapProject> {
  if (!Array.isArray(record.buffers) || record.buffers.some(buffer => !(buffer instanceof Blob))) {
    throw new Error('Invalid autosave binary buffers');
  }
  const buffers: ArrayBuffer[] = [];
  for (const blob of record.buffers) buffers.push(await blob.arrayBuffer());
  const bufferFor = (view: BufferView, elementBytes: number): ArrayBuffer => {
    if (!view || !Number.isSafeInteger(view.buffer) || !Number.isSafeInteger(view.byteOffset) || !Number.isSafeInteger(view.length)
      || view.buffer < 0 || view.byteOffset < 0 || view.length < 0 || view.byteOffset % elementBytes !== 0) {
      throw new Error('Invalid autosave binary view');
    }
    const buffer = buffers[view.buffer];
    if (!buffer || view.byteOffset > buffer.byteLength || view.length > (buffer.byteLength - view.byteOffset) / elementBytes) {
      throw new Error('Autosave binary view exceeds its buffer');
    }
    return buffer;
  };
  return mapArrays(record.project,
    view => new Int16Array(bufferFor(view, 2), view.byteOffset, view.length),
    view => {
      const buffer = bufferFor(view, 8);
      if (view.length % 2 !== 0) throw new Error('Invalid autosave point coordinates');
      return new Float64Array(buffer, view.byteOffset, view.length);
    });
}
