import type JSZip from "jszip";
import type { JSZipObject } from "jszip";
import { t } from "@wc2/i18n";

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
const crcSlices = [crcTable];
for (let slice = 1; slice < 8; slice++) crcSlices.push(Uint32Array.from(crcSlices[slice - 1]!, value =>
  crcTable[value & 255]! ^ (value >>> 8)));

function updateCrc32(crc: number, bytes: Uint8Array): number {
  const [a, b, c, d, e, f, g, h] = crcSlices;
  let index = 0;
  
  
  for (; index + 8 <= bytes.length; index += 8) {
    const word = crc ^ bytes[index]! ^ bytes[index + 1]! << 8 ^ bytes[index + 2]! << 16 ^ bytes[index + 3]! << 24;
    crc = h![word & 255]! ^ g![word >>> 8 & 255]! ^ f![word >>> 16 & 255]! ^ e![word >>> 24]!
      ^ d![bytes[index + 4]!]! ^ c![bytes[index + 5]!]! ^ b![bytes[index + 6]!]! ^ a![bytes[index + 7]!]!;
  }
  for (; index < bytes.length; index++) crc = crcTable[(crc ^ bytes[index]!) & 255]! ^ (crc >>> 8);
  return crc;
}

export function crc32(bytes: Uint8Array): number {
  return (updateCrc32(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

 
export function readVerifiedZipEntry(entry: JSZipObject, maximumBytes: number, collect: true): Promise<Uint8Array>;
export function readVerifiedZipEntry(entry: JSZipObject, maximumBytes: number, collect: false): Promise<void>;
export function readVerifiedZipEntry(entry: JSZipObject, maximumBytes: number, collect: boolean): Promise<Uint8Array | void> {
  const info = (entry as JSZipObject & { _data: { uncompressedSize: number; crc32: number } })._data;
  if (!Number.isSafeInteger(info?.uncompressedSize) || info.uncompressedSize < 0 || info.uncompressedSize > maximumBytes) {
    return Promise.reject(new Error(t("error.nativeArchiveEntryLarge", { name: entry.name })));
  }
  const output = collect ? new Uint8Array(info.uncompressedSize) : undefined;
  return new Promise((resolve, reject) => {
    const stream = (entry as JSZipObject & {
      internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
    }).internalStream("uint8array");
    let bytes = 0, crc = 0xffffffff, settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      stream.pause();
      reject(error);
    };
    stream.on("data", chunk => {
      if (settled) return;
      if (bytes + chunk.byteLength > info.uncompressedSize) {
        fail(new Error(t("error.nativeArchiveEntryLarge", { name: entry.name })));
        return;
      }
      crc = updateCrc32(crc, chunk);
      output?.set(chunk, bytes);
      bytes += chunk.byteLength;
    });
    stream.on("error", fail);
    stream.on("end", () => {
      if (settled) return;
      if (bytes !== info.uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== (info.crc32 >>> 0)) {
        fail(new Error(t("error.nativeArchiveEntryDamaged", { name: entry.name, reason: "CRC32 / size mismatch" })));
        return;
      }
      settled = true;
      resolve(output);
    });
    stream.resume();
  });
}

export async function verifyZipEntries(zip: JSZip, entryLimit: (name: string) => number, maximumTotalBytes: number,
  retain?: { maximumBytes: number; include: (name: string) => boolean }): Promise<Map<string, Uint8Array>> {
  const entries = Object.values(zip.files).filter(entry => !entry.dir);
  let total = 0;
  for (const entry of entries) {
    const size = (entry as JSZipObject & { _data: { uncompressedSize: number } })._data?.uncompressedSize;
    if (!Number.isSafeInteger(size) || size < 0 || size > entryLimit(entry.name)) {
      throw new Error(t("error.nativeArchiveEntryLarge", { name: entry.name }));
    }
    total += size;
    if (!Number.isSafeInteger(total) || total > maximumTotalBytes) {
      throw new Error(t("error.nativePackageUncompressedLarge", { limit: maximumTotalBytes }));
    }
  }
  const retained = new Map<string, Uint8Array>();
  let remaining = retain?.maximumBytes ?? 0;
  for (const entry of entries) {
    const size = (entry as JSZipObject & { _data: { uncompressedSize: number } })._data.uncompressedSize;
    if (retain?.include(entry.name) && size <= remaining) {
      retained.set(entry.name, await readVerifiedZipEntry(entry, entryLimit(entry.name), true));
      remaining -= size;
    } else await readVerifiedZipEntry(entry, entryLimit(entry.name), false);
  }
  return retained;
}
