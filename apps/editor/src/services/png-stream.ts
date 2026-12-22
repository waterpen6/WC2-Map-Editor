import { assertImageDimensions } from '../composables/image-file-policy';

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const CHUNK_BYTES = 256 * 1024;
export const STREAM_IMAGE_PIXELS = 16 * 1024 * 1024;
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

function crc32(bytes: Uint8Array, crc = 0xffffffff): number {
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8);
  return crc >>> 0;
}

function invalid(): never { throw new Error('Invalid PNG image data'); }

async function bytesAt(file: Blob, offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
  if (offset + length > file.size) invalid();
  return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
}

interface PngHeader {
  width: number; height: number; depth: number; channels: number; color: number; interlace: number;
  palette?: Uint8Array; transparency?: Uint8Array;
  data: Array<{ start: number; length: number }>;
}

async function readHeader(file: Blob): Promise<PngHeader> {
  const signature = await bytesAt(file, 0, 8);
  if (!SIGNATURE.every((byte, index) => signature[index] === byte)) invalid();
  let header: PngHeader | undefined, offset = 8, ended = false, dataEnded = false;
  while (offset < file.size) {
    const chunk = await bytesAt(file, offset, 8);
    const length = new DataView(chunk.buffer).getUint32(0);
    const typeBytes = chunk.subarray(4), type = String.fromCharCode(...typeBytes);
    if (offset + length + 12 > file.size) invalid();
    let crc = crc32(typeBytes);
    for (let at = 0; at < length; at += CHUNK_BYTES) {
      crc = crc32(await bytesAt(file, offset + 8 + at, Math.min(CHUNK_BYTES, length - at)), crc);
    }
    const checksum = await bytesAt(file, offset + 8 + length, 4);
    if (((crc ^ 0xffffffff) >>> 0) !== new DataView(checksum.buffer).getUint32(0)) invalid();
    if (type === 'IHDR') {
      if (header || offset !== 8 || length !== 13) invalid();
      const bytes = await bytesAt(file, offset + 8, 13), view = new DataView(bytes.buffer);
      const width = view.getUint32(0), height = view.getUint32(4), depth = bytes[8]!, color = bytes[9]!;
      assertImageDimensions({ width, height });
      const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color];
      const allowedDepths = color === 0 ? [1, 2, 4, 8, 16] : color === 3 ? [1, 2, 4, 8] : [8, 16];
      if (!channels || !allowedDepths.includes(depth) || bytes[10] !== 0 || bytes[11] !== 0 || bytes[12]! > 1) invalid();
      header = { width, height, depth, color, channels, interlace: bytes[12]!, data: [] };
    } else {
      if (!header) invalid();
      if (type === 'IDAT') {
        if (dataEnded || header.color === 3 && !header.palette) invalid();
        header.data.push({ start: offset + 8, length });
      } else {
        if (header.data.length) dataEnded = true;
        if (type === 'PLTE') {
          if (header.palette || header.data.length || length === 0 || length > 768 || length % 3
            || header.color === 0 || header.color === 4 || header.color === 3 && length / 3 > 2 ** header.depth) invalid();
          header.palette = await bytesAt(file, offset + 8, length);
        } else if (type === 'tRNS') {
          if (header.transparency || header.data.length
            || !(header.color === 0 && length === 2 || header.color === 2 && length === 6
              || header.color === 3 && header.palette && length > 0 && length <= header.palette.length / 3)) invalid();
          header.transparency = await bytesAt(file, offset + 8, length);
        } else if (type === 'IEND') {
          if (length || !header.data.length) invalid();
          ended = true;
        } else if ((typeBytes[0]! & 32) === 0) invalid();
      }
    }
    offset += length + 12;
    if (ended) break;
  }
  if (!header || !ended || offset !== file.size) invalid();
  return header;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c, da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

 
export async function decodePngStream(file: Blob, targetWidth: number, targetHeight: number): Promise<Uint8ClampedArray> {
  assertImageDimensions({ width: targetWidth, height: targetHeight });
  const header = await readHeader(file);
  let part = 0, partOffset = 0;
  const compressed = new ReadableStream<BufferSource>({
    async pull(controller) {
      while (part < header.data.length && partOffset === header.data[part]!.length) { part++; partOffset = 0; }
      if (part === header.data.length) { controller.close(); return; }
      const entry = header.data[part]!, size = Math.min(16 * 1024, entry.length - partOffset);
      controller.enqueue(await bytesAt(file, entry.start + partOffset, size));
      partOffset += size;
    }
  });
  const reader = compressed.pipeThrough(new DecompressionStream('deflate')).getReader();
  let pending = new Uint8Array(0), consumed = 0;
  async function fill(row: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < row.length) {
      if (consumed === pending.length) {
        const next = await reader.read();
        if (next.done) invalid();
        pending = next.value; consumed = 0;
      }
      const size = Math.min(row.length - offset, pending.length - consumed);
      row.set(pending.subarray(consumed, consumed + size), offset);
      offset += size; consumed += size;
    }
  }
  try {
    const pixels = new Uint8ClampedArray(targetWidth * targetHeight * 4);
    const sourceX = Uint32Array.from({ length: targetWidth }, (_, x) => Math.min(header.width - 1, Math.floor((x + .5) * header.width / targetWidth)));
    const sourceY = Uint32Array.from({ length: targetHeight }, (_, y) => Math.min(header.height - 1, Math.floor((y + .5) * header.height / targetHeight)));
    const passes = header.interlace ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
    const bytesPerPixel = Math.max(1, Math.ceil(header.channels * header.depth / 8));
    const transparent = header.transparency;
    const transparentValue = (channel: number) => transparent ? transparent[channel * 2]! * 256 + transparent[channel * 2 + 1]! : -1;
    for (const pass of passes) {
      const [x0, y0, dx, dy] = pass as [number, number, number, number];
      const width = Math.max(0, Math.ceil((header.width - x0) / dx)), height = Math.max(0, Math.ceil((header.height - y0) / dy));
      if (!width || !height) continue;
      const stride = Math.ceil(width * header.channels * header.depth / 8);
      let previous = new Uint8Array(stride), row = new Uint8Array(stride);
      const filtered = new Uint8Array(stride + 1);
      const columns: Array<{ target: number; sample: number }> = [];
      for (let x = 0; x < targetWidth; x++) if (sourceX[x]! >= x0 && (sourceX[x]! - x0) % dx === 0) {
        columns.push({ target: x, sample: (sourceX[x]! - x0) / dx });
      }
      let targetY = 0;
      for (let y = 0; y < height; y++) {
        await fill(filtered);
        const filter = filtered[0]!;
        if (filter > 4) invalid();
        for (let byte = 0; byte < stride; byte++) {
          const a = byte >= bytesPerPixel ? row[byte - bytesPerPixel]! : 0;
          const b = previous[byte]!, c = byte >= bytesPerPixel ? previous[byte - bytesPerPixel]! : 0;
          const predictor = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >>> 1 : paeth(a, b, c);
          row[byte] = filtered[byte + 1]! + predictor;
        }
        const sy = y0 + y * dy;
        while (targetY < targetHeight && sourceY[targetY]! < sy) targetY++;
        const raw = (x: number, channel: number): number => {
          const sample = x * header.channels + channel;
          return header.depth === 16 ? row[sample * 2]! * 256 + row[sample * 2 + 1]!
            : header.depth === 8 ? row[sample]!
            : (row[Math.floor(sample * header.depth / 8)]! >>> (8 - header.depth - sample * header.depth % 8)) & ((1 << header.depth) - 1);
        };
        const scaled = (x: number, channel: number) => Math.round(raw(x, channel) * 255 / (2 ** header.depth - 1));
        
        if (header.color === 3) for (let x = 0; x < width; x++) if (raw(x, 0) * 3 >= header.palette!.length) invalid();
        while (targetY < targetHeight && sourceY[targetY] === sy) {
          for (const { target, sample } of columns) {
            const at = (targetY * targetWidth + target) * 4;
            if (header.color === 3) {
              const index = raw(sample, 0), palette = header.palette!;
              pixels[at] = palette[index * 3]!; pixels[at + 1] = palette[index * 3 + 1]!; pixels[at + 2] = palette[index * 3 + 2]!;
              pixels[at + 3] = transparent?.[index] ?? 255;
            } else if (header.color === 0 || header.color === 4) {
              pixels[at] = pixels[at + 1] = pixels[at + 2] = scaled(sample, 0);
              pixels[at + 3] = header.color === 4 ? scaled(sample, 1) : raw(sample, 0) === transparentValue(0) ? 0 : 255;
            } else {
              pixels[at] = scaled(sample, 0); pixels[at + 1] = scaled(sample, 1); pixels[at + 2] = scaled(sample, 2);
              pixels[at + 3] = header.color === 6 ? scaled(sample, 3)
                : [0,1,2].every(channel => raw(sample, channel) === transparentValue(channel)) ? 0 : 255;
            }
          }
          targetY++;
        }
        [previous, row] = [row, previous];
      }
    }
    if (consumed !== pending.length || !(await reader.read()).done) invalid();
    return pixels;
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

function pngChunk(type: string, bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(bytes.length + 12), view = new DataView(chunk.buffer);
  view.setUint32(0, bytes.length);
  chunk.set(new TextEncoder().encode(type), 4); chunk.set(bytes, 8);
  view.setUint32(bytes.length + 8, (crc32(chunk.subarray(4, bytes.length + 8)) ^ 0xffffffff) >>> 0);
  return chunk;
}

 
export async function encodePngStream(image: ImageData, maxBytes: number, signal?: AbortSignal): Promise<Blob> {
  if (image.data.length !== image.width * image.height * 4) throw new Error('Image pixels are no longer available');
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, image.width); view.setUint32(4, image.height); header[8] = 8; header[9] = 6;
  const chunks: BlobPart[] = [SIGNATURE, pngChunk('IHDR', header)];
  const stride = image.width * 4, rowsPerChunk = Math.max(1, Math.floor(CHUNK_BYTES / (stride + 1)));
  let y = 0, size = 45;
  const source = new ReadableStream<BufferSource>({
    async pull(controller) {
      signal?.throwIfAborted();
      if (y === image.height) { controller.close(); return; }
      const rows = Math.min(rowsPerChunk, image.height - y), bytes = new Uint8Array(rows * (stride + 1));
      for (let row = 0; row < rows; row++, y++) {
        const at = row * (stride + 1), base = y * stride;
        bytes[at] = 1;
        for (let x = 0; x < stride; x++) bytes[at + 1 + x] = image.data[base + x]! - (x >= 4 ? image.data[base + x - 4]! : 0);
      }
      controller.enqueue(bytes);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  });
  const reader = source.pipeThrough(new CompressionStream('deflate')).getReader();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length + 12;
      if (size > maxBytes) throw new Error('Encoded PNG exceeds the project asset size limit');
      chunks.push(pngChunk('IDAT', next.value));
    }
    chunks.push(pngChunk('IEND', new Uint8Array(0)));
    return new Blob(chunks, { type: 'image/png' });
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
