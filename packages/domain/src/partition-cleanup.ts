import { minimumSplitAreaCells } from "./area-split-policy";
import type { MapDocument } from "./types";



export function mergeSmallPartitionGroups(
  map: MapDocument,
  cells: readonly number[] | Int32Array,
  groups: Int32Array,
  offset: number,
  count: number
): number {
  if (count <= 1) return count;
  const minimum = minimumSplitAreaCells(cells.length / count);
  const sizes = new Uint32Array(count);
  const cores = new Uint8Array(count);
  const parents = Int32Array.from({ length: count }, (_, id) => id);
  const contacts = Array.from({ length: count }, () => new Map<number, number>());
  const width = map.width / map.gridSize, height = map.height / map.gridSize;
  let group = 0, matching = 0;
  const visit = (neighbor: number): void => {
    const other = groups[neighbor]! - offset;
    if (other === group) matching++;
    else if (other >= 0 && other < count) {
      contacts[group]!.set(other, (contacts[group]!.get(other) ?? 0) + 1);
    }
  };
  for (const cell of cells) {
    group = groups[cell]! - offset;
    sizes[group]!++;
    matching = 0;
    const x = cell % width, y = Math.floor(cell / width);
    if (x > 0) visit(cell - 1);
    else if (map.wrapX && width > 1) visit(cell + width - 1);
    if (x + 1 < width) visit(cell + 1);
    else if (map.wrapX && width > 1) visit(cell - width + 1);
    if (y > 0) visit(cell - width);
    if (y + 1 < height) visit(cell + width);
    if (matching === 4) cores[group] = 1;
  }
  const stable = (id: number): boolean => sizes[id]! >= minimum && cores[id] === 1;
  const pending = Array.from({ length: count }, (_, id) => id)
    .filter(id => !stable(id)).sort((a, b) => sizes[a]! - sizes[b]! || a - b);
  for (const id of pending) {
    if (parents[id] !== id || stable(id)) continue;
    const target = [...contacts[id]!.keys()].sort((a, b) =>
      Number(stable(b)) - Number(stable(a))
      || contacts[id]!.get(b)! - contacts[id]!.get(a)!
      || sizes[b]! - sizes[a]! || a - b)[0];
    if (target === undefined) continue;
    parents[id] = target;
    sizes[target] = sizes[target]! + sizes[id]!;
    cores[target] = cores[target]! | cores[id]!;
    contacts[target]!.delete(id);
    for (const [neighbor, length] of contacts[id]!) {
      if (neighbor === target) continue;
      contacts[neighbor]!.delete(id);
      const joinedLength = (contacts[target]!.get(neighbor) ?? 0) + length;
      contacts[target]!.set(neighbor, joinedLength);
      contacts[neighbor]!.set(target, joinedLength);
    }
    contacts[id]!.clear();
  }
  const remap = new Map<number, number>();
  for (let id = 0; id < count; id++) {
    let root = id;
    while (parents[root] !== root) root = parents[root]!;
    parents[id] = root;
    if (!remap.has(root)) remap.set(root, offset + remap.size);
  }
  const targetIds = Int32Array.from(parents, parent => remap.get(parent)!);
  for (const cell of cells) groups[cell] = targetIds[groups[cell]! - offset]!;
  return remap.size;
}
