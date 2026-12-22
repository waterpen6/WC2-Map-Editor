import type { Rect } from '@wc2/domain';

 
export class SourceContourIndex<T> {
  private readonly columns: number;
  private readonly rows: number;
  private readonly left: number;
  private readonly top: number;
  private readonly offsets: Uint32Array;
  private readonly members: Uint32Array;
  private readonly visited: Uint32Array;
  private readonly result: T[] = [];
  private stamp = 0;

  constructor(private readonly items: readonly { bounds: Rect; value: T }[]) {
    let left = 0, top = 0, right = 0, bottom = 0;
    for (const { bounds: b } of items) {
      left = Math.min(left, b.x); top = Math.min(top, b.y);
      right = Math.max(right, b.x + b.width); bottom = Math.max(bottom, b.y + b.height);
    }
    this.left = Math.floor(left / 8); this.top = Math.floor(top / 8);
    this.columns = Math.floor(right / 8) - this.left + 1;
    this.rows = Math.floor(bottom / 8) - this.top + 1;
    const offsets = this.offsets = new Uint32Array(this.columns * this.rows + 1);
    for (const { bounds: b } of items) {
      const x0 = Math.floor(b.x / 8) - this.left, x1 = Math.floor((b.x + b.width) / 8) - this.left;
      const y0 = Math.floor(b.y / 8) - this.top, y1 = Math.floor((b.y + b.height) / 8) - this.top;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) offsets[y * this.columns + x + 1]!++;
    }
    for (let i = 1; i < offsets.length; i++) offsets[i] = offsets[i]! + offsets[i - 1]!;
    this.members = new Uint32Array(offsets[offsets.length - 1]!);
    const cursor = offsets.slice();
    for (let id = 0; id < items.length; id++) {
      const b = items[id]!.bounds;
      const x0 = Math.floor(b.x / 8) - this.left, x1 = Math.floor((b.x + b.width) / 8) - this.left;
      const y0 = Math.floor(b.y / 8) - this.top, y1 = Math.floor((b.y + b.height) / 8) - this.top;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const bin = y * this.columns + x;
        this.members[cursor[bin]!] = id;
        cursor[bin] = cursor[bin]! + 1;
      }
    }
    this.visited = new Uint32Array(items.length);
  }

   
  search(b: Rect): T[] {
    const result = this.result; result.length = 0;
    if (++this.stamp === 0x100000000) { this.visited.fill(0); this.stamp = 1; }
    const x0 = Math.max(0, Math.floor(b.x / 8) - this.left), x1 = Math.min(this.columns - 1, Math.floor((b.x + b.width) / 8) - this.left);
    const y0 = Math.max(0, Math.floor(b.y / 8) - this.top), y1 = Math.min(this.rows - 1, Math.floor((b.y + b.height) / 8) - this.top);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const bin = y * this.columns + x;
      for (let p = this.offsets[bin]!; p < this.offsets[bin + 1]!; p++) {
        const id = this.members[p]!;
        if (this.visited[id] === this.stamp) continue;
        this.visited[id] = this.stamp;
        const item = this.items[id]!, a = item.bounds;
        if (a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y) result.push(item.value);
      }
    }
    return result;
  }
}
