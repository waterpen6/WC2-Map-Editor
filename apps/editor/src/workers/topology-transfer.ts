import { edgeKey, type AreaGeometrySnapshot } from '@wc2/domain';

export interface PackedTopology extends Omit<AreaGeometrySnapshot, 'extents' | 'adjacencyEdges'> {
  extents: Float64Array;
  adjacencyEdges: Float64Array;
}

export function packTopology(snapshot: AreaGeometrySnapshot | null | undefined): PackedTopology | undefined {
  if (!snapshot) return undefined;
  const extents = new Float64Array(snapshot.extents.length * 6);
  snapshot.extents.forEach(([id, e], i) => extents.set([id, e.minX, e.minY, e.maxX, e.maxY, e.count], i * 6));
  const adjacencyEdges = new Float64Array(snapshot.adjacencyEdges.length * 3);
  snapshot.adjacencyEdges.forEach(([, e], i) => adjacencyEdges.set([e.left, e.right, e.weight], i * 3));
  return { ...snapshot, extents, adjacencyEdges };
}

export function unpackTopology(packed: PackedTopology): AreaGeometrySnapshot {
  const extents: AreaGeometrySnapshot['extents'] = [], adjacencyEdges: AreaGeometrySnapshot['adjacencyEdges'] = [];
  for (let i = 0; i < packed.extents.length; i += 6) {
    const p = packed.extents;
    extents.push([p[i]!, { minX: p[i + 1]!, minY: p[i + 2]!, maxX: p[i + 3]!, maxY: p[i + 4]!, count: p[i + 5]! }]);
  }
  for (let i = 0; i < packed.adjacencyEdges.length; i += 3) {
    const p = packed.adjacencyEdges;
    adjacencyEdges.push([edgeKey(p[i]!, p[i + 1]!), { left: p[i]!, right: p[i + 1]!, weight: p[i + 2]! }]);
  }
  return { ...packed, extents, adjacencyEdges };
}

export function topologyBuffers(packed: PackedTopology | undefined): ArrayBuffer[] {
  return packed ? [packed.extents.buffer as ArrayBuffer, packed.adjacencyEdges.buffer as ArrayBuffer] : [];
}
