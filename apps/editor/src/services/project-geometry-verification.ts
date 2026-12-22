import { mapContentLayer, type MapContentVisualLayer, type MapDocument, type Point, type RasterChange } from '@wc2/domain';



function closedLoopSignature(points: readonly Point[]): string {
  const vertices = points.map(point => JSON.stringify([point.x, point.y]));
  return JSON.stringify(vertices.map((start, i) => {
    const end = vertices[(i + 1) % vertices.length]!;
    return start <= end ? [start, end] : [end, start];
  }).map(edge => JSON.stringify(edge)).sort());
}

function samePoints(left: readonly Point[], right: readonly Point[]): boolean {
  return left.length === right.length && left.every((point, index) =>
    point.x === right[index]!.x && point.y === right[index]!.y);
}

function sameGeometry(expected: MapContentVisualLayer, actual: MapContentVisualLayer): boolean {
  if (expected.vectorAreaShapes.length !== actual.vectorAreaShapes.length
    || expected.vectorBoundaries.length !== actual.vectorBoundaries.length) return false;
  for (let i = 0; i < expected.vectorAreaShapes.length; i++) {
    const left = expected.vectorAreaShapes[i]!, right = actual.vectorAreaShapes[i]!;
    if (left.areaId !== right.areaId || left.loops.length !== right.loops.length) return false;
    if (left.loops.every((loop, j) => samePoints(loop, right.loops[j]!))) continue;
    const loops = right.loops.map(closedLoopSignature).sort();
    if (left.loops.map(closedLoopSignature).sort().some((loop, j) => loop !== loops[j])) return false;
  }
  return expected.vectorBoundaries.every((left, i) => {
    const right = actual.vectorBoundaries[i]!;
    if (left.id !== right.id || left.areaA !== right.areaA || left.areaB !== right.areaB
      || left.closed !== right.closed || left.points.length !== right.points.length) return false;
    return samePoints(left.points, right.points)
      || (left.closed && closedLoopSignature(left.points) === closedLoopSignature(right.points));
  });
}

export function verifyUpgradedMapGeometry(source: MapDocument, expected: MapContentVisualLayer,
  restored: MapDocument | undefined): MapContentVisualLayer {
  const layer = restored && mapContentLayer(restored);
  if (!restored || !layer || restored.uid !== source.uid || restored.mapId !== source.mapId
    || restored.width !== source.width || restored.height !== source.height || restored.gridSize !== source.gridSize
    || restored.wrapX !== source.wrapX || layer.sourceCoastVersion !== expected.sourceCoastVersion
    || restored.areaIds.length !== source.areaIds.length
    || (restored.areaIds !== source.areaIds && restored.areaIds.some((id, index) => id !== source.areaIds[index]))
    || !sameGeometry(expected, layer)) {
    throw new Error('海岸转换回读结果不一致，已保留原工程和转换前备份。');
  }
  return layer;
}

 
export function verifyNativePartitionRepair(before: MapDocument, after: MapDocument, changes: readonly RasterChange[]): void {
  const fail = () => { throw new Error('原生分区修复的地块属性、通行关系或网格校验失败，原地图已保留。'); };
  const expectedCells = new Map(changes.map(change => [change.index, change]));
  if (before.areaIds.length !== after.areaIds.length || expectedCells.size !== changes.length) fail();
  for (let i = 0; i < before.areaIds.length; i++) {
    const change = expectedCells.get(i);
    if (change && change.before !== before.areaIds[i] || after.areaIds[i] !== (change?.after ?? before.areaIds[i])) fail();
  }
  if (Object.keys(before.areas).length !== Object.keys(after.areas).length) fail();
  for (const [id, area] of Object.entries(before.areas)) {
    const { bounds: _bounds, ...properties } = area;
    const { bounds: _nextBounds, ...actual } = after.areas[Number(id)] ?? {};
    if (JSON.stringify(properties) !== JSON.stringify(actual)) fail();
  }
  if (JSON.stringify(before.blockedEdges) !== JSON.stringify(after.blockedEdges)
    || JSON.stringify(before.oneWayEdges) !== JSON.stringify(after.oneWayEdges)) fail();
  const key = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;
  const contacts = (map: MapDocument) => {
    const edges = new Set<string>(), width = map.width / map.gridSize;
    const add = (a: number, b: number) => { if (a >= 0 && b >= 0 && a !== b) edges.add(key(a, b)); };
    for (let i = 0; i < map.areaIds.length; i++) {
      if (i % width + 1 < width) add(map.areaIds[i]!, map.areaIds[i + 1]!);
      else if (map.wrapX) add(map.areaIds[i]!, map.areaIds[i + 1 - width]!);
      if (i + width < map.areaIds.length) add(map.areaIds[i]!, map.areaIds[i + width]!);
    }
    return edges;
  };
  const originalContacts = contacts(before), expected = contacts(after);
  const configured = new Set(before.blockedEdges);
  for (const edge of before.oneWayEdges ?? []) configured.add(key(edge.from, edge.to));
  for (const area of Object.values(before.areas)) for (const from of Object.keys(area.entryCosts ?? {})) configured.add(key(Number(from), area.id));
  for (const [from, neighbors] of Object.entries(before.adjacency)) for (const to of neighbors) {
    const edge = key(Number(from), to);
    if (!originalContacts.has(edge) || configured.has(edge)) expected.add(edge);
  }
  const actual = new Set<string>();
  for (const [from, neighbors] of Object.entries(after.adjacency)) for (const to of neighbors) {
    if (!after.adjacency[to]?.includes(Number(from))) fail();
    actual.add(key(Number(from), to));
  }
  if (expected.size !== actual.size || [...expected].some(edge => !actual.has(edge))) fail();
}
