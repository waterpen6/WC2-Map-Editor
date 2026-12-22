
export function canonicalizeNativeAdjacency(bytes, expectedCount) {
  const invalid = () => { throw new Error("地图连接二进制无效，不能校验编辑元数据。"); };
  if (bytes.byteLength < 4 || bytes.byteLength % 4) invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = index => view.getInt32(index * 4, true);
  const extended = word(0) === -2;
  if (extended && bytes.byteLength < 16) invalid();
  const count = word(extended ? 1 : 0);
  if (count !== expectedCount || count < 1 || count > 65535) invalid();
  const total = extended ? word(2) : 0;
  if (extended ? total < 0 || bytes.byteLength !== (count + total + 4) * 4
    || word(3) !== 0 || word(count + 3) !== total
    : bytes.byteLength !== (1 + count * 17) * 4) invalid();
  const rows = [];
  let edgeCount = 0;
  for (let id = 0; id < count; id++) {
    const start = extended ? word(3 + id) : 0;
    const degree = extended ? word(4 + id) - start : word(1 + id * 17);
    if (start < 0 || degree < 0 || (extended ? start + degree > total : degree > 16)) invalid();
    const row = [];
    const unique = new Set();
    for (let index = 0; index < degree; index++) {
      const neighbor = word(extended ? count + 4 + start + index : 2 + id * 17 + index);
      if (neighbor < 0 || neighbor >= count || neighbor === id || unique.has(neighbor)) invalid();
      unique.add(neighbor);
      row.push(neighbor);
    }
    rows.push(row);
    edgeCount += degree;
  }
  const outputExtended = rows.some(row => row.length > 16);
  const result = new Uint8Array((outputExtended ? count + edgeCount + 4 : 1 + count * 17) * 4);
  const output = new DataView(result.buffer);
  const set = (index, value) => output.setInt32(index * 4, value, true);
  set(0, outputExtended ? -2 : count);
  if (outputExtended) { set(1, count); set(2, edgeCount); set(3, 0); }
  let cursor = 0;
  rows.forEach((row, id) => {
    if (outputExtended) {
      row.forEach(neighbor => set(count + 4 + cursor++, neighbor));
      set(id + 4, cursor);
    } else {
      set(1 + id * 17, row.length);
      for (let index = 0; index < 16; index++) set(2 + id * 17 + index, row[index] ?? -1);
    }
  });
  return result;
}
