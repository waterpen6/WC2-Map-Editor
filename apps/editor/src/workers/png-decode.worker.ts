import { decode, encode } from "fast-png";
import { decodePngStream, STREAM_IMAGE_PIXELS } from '../services/png-stream';
import { assertImageDimensions, readImageDimensions } from '../composables/image-file-policy';

interface PngDecodeRequest {
  type: "decode";
  file: Blob;
  width: number;
  height: number;
}

interface PngEncodeRequest {
  type: "encode";
  pixels: ArrayBuffer;
  width: number;
  height: number;
}

type PngDecodeResponse =
  | { ok: true; type: "decode"; pixels: ArrayBuffer }
  | { ok: true; type: "encode"; bytes: ArrayBuffer }
  | { ok: false; message: string };

interface WorkerContext {
  onmessage: ((event: MessageEvent<PngDecodeRequest | PngEncodeRequest>) => void) | null;
  postMessage(message: PngDecodeResponse, transfer?: Transferable[]): void;
}

const context = self as unknown as WorkerContext;

context.onmessage = async (event) => {
  try {
    if (event.data.type === "encode") {
      const encoded = encode({
        width: event.data.width,
        height: event.data.height,
        data: new Uint8ClampedArray(event.data.pixels),
        depth: 8,
        channels: 4
      });
      const bytes = encoded.buffer.slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength
      ) as ArrayBuffer;
      context.postMessage({ ok: true, type: "encode", bytes }, [bytes]);
      return;
    }
    const { file, width, height } = event.data;
    assertImageDimensions({ width, height });
    const dimensions = readImageDimensions(new Uint8Array(await file.slice(0, 24).arrayBuffer()));
    if (!dimensions) throw new Error('Invalid PNG dimensions');
    assertImageDimensions(dimensions);
    if (dimensions.width * dimensions.height > STREAM_IMAGE_PIXELS) {
      const pixels = (await decodePngStream(file, width, height)).buffer as ArrayBuffer;
      context.postMessage({ ok: true, type: 'decode', pixels }, [pixels]);
      return;
    }
    const decoded = decode(await file.arrayBuffer(), { checkCrc: true });
    if (decoded.palette && decoded.data.length !== Math.ceil(decoded.width * decoded.depth / 8) * decoded.height * decoded.channels) {
      throw new Error("Invalid PNG palette data size");
    }
    const pixels = resizeNearest(
      decoded.data,
      decoded.width,
      decoded.height,
      decoded.channels,
      decoded.depth,
      decoded.transparency,
      event.data.width,
      event.data.height,
      decoded.palette
    );
    const pixelsBuffer = pixels.buffer as ArrayBuffer;
    context.postMessage({ ok: true, type: "decode", pixels: pixelsBuffer }, [pixelsBuffer]);
  } catch {
    context.postMessage({
      ok: false,
      message: ""
    });
  }
};

function resizeNearest(
  source: Uint8Array | Uint8ClampedArray | Uint16Array,
  sourceWidth: number,
  sourceHeight: number,
  channels: number,
  depth: number,
  transparency: Uint16Array | undefined,
  targetWidth: number,
  targetHeight: number,
  palette?: readonly (readonly number[])[]
): Uint8ClampedArray {
  const target = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  for (let y = 0; y < targetHeight; y += 1) {
    const sourceY = Math.min(sourceHeight - 1, Math.floor((y + 0.5) * sourceHeight / targetHeight));
    for (let x = 0; x < targetWidth; x += 1) {
      const sourceX = Math.min(sourceWidth - 1, Math.floor((x + 0.5) * sourceWidth / targetWidth));
      const output = (y * targetWidth + x) * 4;
      
      if (palette) {
        const color = palette[rawSample(source, sourceWidth, sourceX, sourceY, 0, channels, depth)];
        if (!color) throw new Error("Invalid PNG palette index");
        target[output] = color[0]!;
        target[output + 1] = color[1]!;
        target[output + 2] = color[2]!;
        target[output + 3] = color[3] ?? 255;
        continue;
      }
      if (channels === 1) {
        const gray = sample(source, sourceWidth, sourceX, sourceY, 0, channels, depth);
        target[output] = gray;
        target[output + 1] = gray;
        target[output + 2] = gray;
        target[output + 3] = transparentGray(source, sourceWidth, sourceX, sourceY, depth, transparency)
          ? 0
          : 255;
        continue;
      }
      if (channels === 2) {
        const gray = sample(source, sourceWidth, sourceX, sourceY, 0, channels, depth);
        target[output] = gray;
        target[output + 1] = gray;
        target[output + 2] = gray;
        target[output + 3] = sample(source, sourceWidth, sourceX, sourceY, 1, channels, depth);
        continue;
      }
      target[output] = sample(source, sourceWidth, sourceX, sourceY, 0, channels, depth);
      target[output + 1] = sample(source, sourceWidth, sourceX, sourceY, 1, channels, depth);
      target[output + 2] = sample(source, sourceWidth, sourceX, sourceY, 2, channels, depth);
      target[output + 3] = channels >= 4
        ? sample(source, sourceWidth, sourceX, sourceY, 3, channels, depth)
        : transparentRgb(source, sourceWidth, sourceX, sourceY, depth, transparency) ? 0 : 255;
    }
  }
  return target;
}

function sample(
  source: Uint8Array | Uint8ClampedArray | Uint16Array,
  width: number,
  x: number,
  y: number,
  channel: number,
  channels: number,
  depth: number
): number {
  if (depth >= 8) {
    const value = source[(y * width + x) * channels + channel] ?? 0;
    return depth === 16 ? Math.round(value / 257) : value;
  }
  const samplesPerByte = 8 / depth;
  const rowBytes = Math.ceil(width * channels / samplesPerByte);
  const sampleIndex = x * channels + channel;
  const byte = source[y * rowBytes + Math.floor(sampleIndex / samplesPerByte)] ?? 0;
  const shift = 8 - depth - sampleIndex % samplesPerByte * depth;
  const maximum = (1 << depth) - 1;
  return Math.round(((byte >> shift) & maximum) * 255 / maximum);
}

function rawSample(
  source: Uint8Array | Uint8ClampedArray | Uint16Array,
  width: number,
  x: number,
  y: number,
  channel: number,
  channels: number,
  depth: number
): number {
  if (depth >= 8) return source[(y * width + x) * channels + channel] ?? 0;
  const samplesPerByte = 8 / depth;
  const rowBytes = Math.ceil(width * channels / samplesPerByte);
  const sampleIndex = x * channels + channel;
  const byte = source[y * rowBytes + Math.floor(sampleIndex / samplesPerByte)] ?? 0;
  const shift = 8 - depth - sampleIndex % samplesPerByte * depth;
  return (byte >> shift) & ((1 << depth) - 1);
}

function transparentGray(
  source: Uint8Array | Uint8ClampedArray | Uint16Array,
  width: number,
  x: number,
  y: number,
  depth: number,
  transparency?: Uint16Array
): boolean {
  return transparency?.[0] !== undefined
    && rawSample(source, width, x, y, 0, 1, depth) === transparency[0];
}

function transparentRgb(
  source: Uint8Array | Uint8ClampedArray | Uint16Array,
  width: number,
  x: number,
  y: number,
  depth: number,
  transparency?: Uint16Array
): boolean {
  return transparency?.length === 3
    && [0, 1, 2].every((channel) =>
      rawSample(source, width, x, y, channel, 3, depth) === transparency[channel]
    );
}
