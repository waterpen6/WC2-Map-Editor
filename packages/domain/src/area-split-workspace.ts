interface AreaSplitWorkspace {
  labels: Int32Array;
  queue: Int32Array;
  component: Int32Array;
  parents: Int32Array;
  subtree: Uint32Array;
}

const MAX_RETAINED_CELLS = 8 * 1024 * 1024;
let cached: AreaSplitWorkspace | undefined;

 
export function areaSplitWorkspace(length: number): AreaSplitWorkspace {
  if (cached && cached.labels.length >= length) {
    cached.labels.fill(0, 0, length);
    return cached;
  }
  const capacity = length > MAX_RETAINED_CELLS ? length : Math.min(MAX_RETAINED_CELLS,
    Math.max(length, (cached?.labels.length ?? 512) * 2));
  let component: Int32Array | undefined;
  let parents: Int32Array | undefined;
  let subtree: Uint32Array | undefined;
  const workspace = {
    labels: new Int32Array(capacity),
    queue: new Int32Array(capacity),
    get component(): Int32Array { return component ??= new Int32Array(capacity); },
    get parents(): Int32Array { return parents ??= new Int32Array(capacity); },
    get subtree(): Uint32Array { return subtree ??= new Uint32Array(capacity); }
  };
  if (capacity <= MAX_RETAINED_CELLS) cached = workspace;
  return workspace;
}
