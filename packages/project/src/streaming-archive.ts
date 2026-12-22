import JSZip from "jszip";
import { t } from "@wc2/i18n";
import archiveLimits from "../../archive-limits.json";
import { mapEntryByteLimit } from "./limits";
import { crc32 } from "./archive-integrity";

export type ArchiveChunkWriter = (chunk: ArrayBuffer) => Promise<void>;

 
export class StreamingArchiveWriter {
  readonly names = new Set<string>();
  readonly entries: Array<{ name: string; dir: false; _data: { uncompressedSize: number } }> = [];
  private uncompressedBytes = 0;
  private readonly directory: ArrayBuffer[] = [];
  private readonly chunks: Blob[] = [];
  private bytes = 0;
  private tail: Promise<void> = Promise.resolve();
  private finished = false;
  private outputBuffer: Uint8Array<ArrayBuffer> | null = null;
  private bufferedBytes = 0;

  constructor(private readonly maximumBytes: number, private readonly signal?: AbortSignal,
    private readonly writeChunk?: ArchiveChunkWriter, private readonly entryDate?: Date) {}

  add(name: string, data: Blob | string | Uint8Array): Promise<void> {
    if (this.finished || this.names.has(name)) return Promise.reject(new Error(t("error.nativePackageDuplicateFile", { name })));
    const size = typeof data === "string" ? new TextEncoder().encode(data).byteLength : data instanceof Blob ? data.size : data.byteLength;
    if (size > mapEntryByteLimit(name)) return Promise.reject(new Error(t("error.nativePackageEntryLarge", { name, limit: mapEntryByteLimit(name) })));
    if (this.names.size >= archiveLimits.maxEntries) return Promise.reject(new Error(t("error.projectEntryCount")));
    if (this.uncompressedBytes + size > archiveLimits.maxUncompressedBytes) return Promise.reject(new Error(t("error.projectExtractedSize")));
    this.uncompressedBytes += size;
    this.entries.push({ name, dir: false, _data: { uncompressedSize: size } });
    this.names.add(name);
    const next = this.tail.then(async () => {
      this.checkAbort();
      const stored = /\.(?:webp|png|jpe?g|zip|wc2map)$/i.test(name) || size <= 16 * 1024;
      if (size <= 128 * 1024 * 1024 && (stored || typeof CompressionStream !== "undefined")) {
        await this.addEncoded(name, data, !stored);
        return;
      }
      const entry = new JSZip();
      entry.file(name, data, { createFolders: false, compression: stored ? "STORE" : "DEFLATE",
        ...(this.entryDate ? { date: this.entryDate } : {}) });
      const encoded = await generateNativeArchive(entry, this.maximumBytes, this.signal, () => {});
      
      const footer = new DataView(await encoded.slice(-22).arrayBuffer());
      if (footer.getUint32(0, true) !== 0x06054b50 || footer.getUint16(10, true) !== 1) {
        throw new Error(t("error.nativePackageManifestInvalid"));
      }
      const directorySize = footer.getUint32(12, true), directoryOffset = footer.getUint32(16, true);
      const central = new Uint8Array(await encoded.slice(directoryOffset, directoryOffset + directorySize).arrayBuffer());
      const view = new DataView(central.buffer);
      if (view.getUint32(0, true) !== 0x02014b50 || directoryOffset + directorySize + 22 !== encoded.size) {
        throw new Error(t("error.nativePackageManifestInvalid"));
      }
      view.setUint32(42, this.bytes, true);
      await this.emit(encoded.slice(0, directoryOffset));
      this.directory.push(central.buffer);
    });
    this.tail = next;
    return next;
  }

  async finish(): Promise<Blob> {
    if (this.finished) throw new Error("Archive has already been finalized");
    this.finished = true;
    await this.tail;
    this.checkAbort();
    const directoryOffset = this.bytes;
    await this.emit(new Blob(this.directory));
    const footer = new ArrayBuffer(22), view = new DataView(footer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, this.names.size, true);
    view.setUint16(10, this.names.size, true);
    view.setUint32(12, this.bytes - directoryOffset, true);
    view.setUint32(16, directoryOffset, true);
    await this.emit(new Blob([footer]));
    await this.flushOutput();
    this.directory.length = 0;
    const result = new Blob(this.chunks, { type: "application/zip" });
    this.chunks.length = 0;
    return result;
  }

  private checkAbort(): void {
    if (this.signal?.aborted) throw new DOMException(t("error.operationCanceled"), "AbortError");
  }

  private async addEncoded(name: string, data: Blob | string | Uint8Array, compress: boolean): Promise<void> {
    const nameBytes = new TextEncoder().encode(name);
    if (nameBytes.length > 0xffff) throw new Error(t("error.nativePackageManifestInvalid"));
    const bytes = typeof data === "string" ? new TextEncoder().encode(data)
      : data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
    this.checkAbort();
    const crc = crc32(bytes);
    
    
    const encoded = compress ? new Uint8Array(await new Response(
      new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate"))
    ).arrayBuffer()).subarray(2, -4) : bytes;
    this.checkAbort();
    const header = new Uint8Array(30 + nameBytes.length);
    const local = new DataView(header.buffer);
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, compress ? 8 : 0, true);
    local.setUint16(12, 33, true); 
    local.setUint32(14, crc, true);
    local.setUint32(18, encoded.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    header.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length);
    const directory = new DataView(central.buffer);
    directory.setUint32(0, 0x02014b50, true);
    directory.setUint16(4, 20, true);
    central.set(header.subarray(4, 28), 6);
    directory.setUint32(42, this.bytes, true);
    central.set(nameBytes, 46);
    
    
    const entry = new Uint8Array(header.length + encoded.length);
    entry.set(header);
    entry.set(encoded, header.length);
    await this.emitBytes(entry);
    this.directory.push(central.buffer);
  }

  private async emitBytes(bytes: Uint8Array): Promise<void> {
    this.checkAbort();
    if (this.bytes + bytes.length > this.maximumBytes) throw new Error(t("error.nativePackageArchiveLarge", { limit: this.maximumBytes }));
    if (this.writeChunk) {
      await this.bufferOutput(bytes);
    } else this.chunks.push(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    this.bytes += bytes.length;
  }

  private async emit(blob: Blob): Promise<void> {
    this.checkAbort();
    if (this.bytes + blob.size > this.maximumBytes) throw new Error(t("error.nativePackageArchiveLarge", { limit: this.maximumBytes }));
    if (this.writeChunk) {
      for (let offset = 0; offset < blob.size; offset += 1024 * 1024) {
        this.checkAbort();
        await this.bufferOutput(new Uint8Array(await blob.slice(offset, offset + 1024 * 1024).arrayBuffer()));
      }
    } else this.chunks.push(blob);
    this.bytes += blob.size;
  }

  
  
  private async bufferOutput(bytes: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < bytes.length) {
      this.checkAbort();
      this.outputBuffer ??= new Uint8Array(1024 * 1024);
      const count = Math.min(bytes.length - offset, this.outputBuffer.length - this.bufferedBytes);
      this.outputBuffer.set(bytes.subarray(offset, offset + count), this.bufferedBytes);
      this.bufferedBytes += count;
      offset += count;
      if (this.bufferedBytes === this.outputBuffer.length) await this.flushOutput();
    }
  }

  private async flushOutput(): Promise<void> {
    if (!this.outputBuffer || this.bufferedBytes === 0) return;
    this.checkAbort();
    const chunk = this.bufferedBytes === this.outputBuffer.length
      ? this.outputBuffer.buffer : this.outputBuffer.buffer.slice(0, this.bufferedBytes);
    this.outputBuffer = null;
    this.bufferedBytes = 0;
    await this.writeChunk!(chunk);
  }
}

 
export function generateNativeArchive(
  zip: JSZip,
  maximumBytes: number,
  signal: AbortSignal | undefined,
  onProgress: JSZip.OnUpdateCallback
): Promise<Blob> {
  if (signal?.aborted) return Promise.reject(new DOMException(t("error.operationCanceled"), "AbortError"));
  const stream = zip.generateInternalStream({
    type: "arraybuffer", streamFiles: true,
    compression: "DEFLATE", compressionOptions: { level: 1 }
  });
  return new Promise((resolve, reject) => {
    const chunks: Blob[] = [];
    let bytes = 0;
    let settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      stream.pause();
      signal?.removeEventListener("abort", abort);
      chunks.length = 0;
      reject(error);
    };
    const abort = (): void => fail(new DOMException(t("error.operationCanceled"), "AbortError"));
    stream.on("data", (chunk, metadata) => {
      if (settled) return;
      try {
        bytes += chunk.byteLength;
        if (bytes > maximumBytes) throw new Error(t("error.nativePackageArchiveLarge", { limit: maximumBytes }));
        chunks.push(new Blob([chunk]));
        onProgress(metadata);
      } catch (error) {
        fail(error);
      }
    });
    stream.on("error", fail);
    stream.on("end", () => {
      if (settled) return;
      try {
        const archive = new Blob(chunks, { type: "application/zip" });
        settled = true;
        signal?.removeEventListener("abort", abort);
        chunks.length = 0;
        resolve(archive);
      } catch (error) {
        fail(error);
      }
    });
    signal?.addEventListener("abort", abort, { once: true });
    stream.resume();
  });
}
