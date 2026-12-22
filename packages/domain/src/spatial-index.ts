import type { Rect } from "./types";

export interface SpatialItem<T> {
  bounds: Rect;
  value: T;
}

interface SpatialNode<T> {
  bounds: Rect;
  children: SpatialNode<T>[];
  items: SpatialItem<T>[];
}

const DEFAULT_NODE_SIZE = 8;

export class PackedRTree<T> {
  private readonly root: SpatialNode<T> | null;

  constructor(items: readonly SpatialItem<T>[], nodeSize = DEFAULT_NODE_SIZE) {
    const size = Math.max(4, Math.min(32, Math.floor(nodeSize)));
    this.root = items.length > 0 ? buildTree(items, size) : null;
  }

  search(bounds: Rect): T[] {
    if (!this.root || !intersects(this.root.bounds, bounds)) return [];
    const result: T[] = [];
    const stack = [this.root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (!intersects(node.bounds, bounds)) continue;
      if (node.children.length > 0) {
        stack.push(...node.children);
        continue;
      }
      for (const item of node.items) {
        if (intersects(item.bounds, bounds)) result.push(item.value);
      }
    }
    return result;
  }
}

function buildTree<T>(items: readonly SpatialItem<T>[], nodeSize: number): SpatialNode<T> {
  let level = packItems(items, nodeSize);
  while (level.length > nodeSize) level = packNodes(level, nodeSize);
  return level.length === 1 ? level[0]! : createBranch(level);
}

function packItems<T>(items: readonly SpatialItem<T>[], nodeSize: number): SpatialNode<T>[] {
  return spatialGroups(items, nodeSize, (item) => item.bounds).map((group) => ({
    bounds: combinedBounds(group.map((item) => item.bounds)),
    children: [],
    items: group
  }));
}

function packNodes<T>(nodes: readonly SpatialNode<T>[], nodeSize: number): SpatialNode<T>[] {
  return spatialGroups(nodes, nodeSize, (node) => node.bounds).map(createBranch);
}

function createBranch<T>(children: SpatialNode<T>[]): SpatialNode<T> {
  return {
    bounds: combinedBounds(children.map((child) => child.bounds)),
    children,
    items: []
  };
}

function spatialGroups<T>(
  entries: readonly T[],
  nodeSize: number,
  boundsOf: (entry: T) => Rect
): T[][] {
  const groupCount = Math.ceil(entries.length / nodeSize);
  const sliceCount = Math.max(1, Math.ceil(Math.sqrt(groupCount)));
  const sliceSize = Math.ceil(entries.length / sliceCount);
  const byX = [...entries].sort((left, right) => centerX(boundsOf(left)) - centerX(boundsOf(right)));
  const groups: T[][] = [];
  for (let offset = 0; offset < byX.length; offset += sliceSize) {
    const slice = byX
      .slice(offset, offset + sliceSize)
      .sort((left, right) => centerY(boundsOf(left)) - centerY(boundsOf(right)));
    for (let index = 0; index < slice.length; index += nodeSize) {
      groups.push(slice.slice(index, index + nodeSize));
    }
  }
  return groups;
}

function combinedBounds(rectangles: readonly Rect[]): Rect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const bounds of rectangles) {
    minX = Math.min(minX, bounds.x);
    minY = Math.min(minY, bounds.y);
    maxX = Math.max(maxX, bounds.x + bounds.width);
    maxY = Math.max(maxY, bounds.y + bounds.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x <= right.x + right.width && left.x + left.width >= right.x &&
    left.y <= right.y + right.height && left.y + left.height >= right.y;
}

function centerX(bounds: Rect): number {
  return bounds.x + bounds.width * 0.5;
}

function centerY(bounds: Rect): number {
  return bounds.y + bounds.height * 0.5;
}
