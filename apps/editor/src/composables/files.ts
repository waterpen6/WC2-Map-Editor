import { createProjectArchive, triggerDownload } from "@wc2/project";
import type { MapProject } from "@wc2/domain";
import { getLocale, t } from "@wc2/i18n";
import { assertImageDimensions, assertSafeImageFile, IMAGE_FILE_LIMITS } from "./image-file-policy";
import { decodePngFileInWorker, encodePngImageInWorker } from "./png-decode-client";
import { encodePngStream, STREAM_IMAGE_PIXELS } from '../services/png-stream';

const DESKTOP_WRITE_CHUNK_BYTES = 4 * 1024 * 1024;

export {
  createNativeMapResourcePackage,
  createNativePackage,
  type NativePackageOptions,
  type NativePackageProgress
} from "./native-package";

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error(t("error.imageRead")));
    reader.readAsDataURL(file);
  });
}

export async function readVerifiedImageFileAsDataUrl(file: File): Promise<string> {
  const decoded = await fileToImageData(file, {
    width: 1,
    height: 1,
    interpolation: "nearest"
  });
  try {
    return await readFileAsDataUrl(file);
  } finally {
    URL.revokeObjectURL(decoded.dataUrl);
  }
}

interface ImageSamplingOptions {
  width: number;
  height: number;
  interpolation?: "smooth" | "nearest";
}

interface ImageDimensions {
  width: number;
  height: number;
}

type ImageSampling = ImageSamplingOptions | ((source: Readonly<ImageDimensions>) => ImageSamplingOptions);

interface DecodedImageData {
  imageData: ImageData;
  dataUrl: string;
  blob: Blob;
  original: ImageDimensions;
}

export async function fileToImageData(file: File, sampling?: ImageSampling, signal?: AbortSignal): Promise<DecodedImageData> {
  signal?.throwIfAborted();
  const headerDimensions = await assertSafeImageFile(file);
  const headerSampling = headerDimensions
    ? (typeof sampling === "function" ? sampling(headerDimensions) : sampling ?? { ...headerDimensions, interpolation: 'nearest' as const })
    : undefined;
  if (headerSampling) assertImageDimensions(headerSampling);
  signal?.throwIfAborted();
  if (headerDimensions && headerSampling?.interpolation === "nearest" && isPngFile(file)) {
    try {
      const imageData = await decodePngFileInWorker(file, headerSampling.width, headerSampling.height, signal);
      return decodedImageResult(file, imageData, headerDimensions);
    } catch (error) {
      signal?.throwIfAborted();
      
      if (headerDimensions.width * headerDimensions.height > STREAM_IMAGE_PIXELS) throw error;
      
    }
  }
  const decoded = await decodeImageFile(file, headerDimensions, sampling);
  try {
    signal?.throwIfAborted();
    const sourceDimensions = { width: decoded.width, height: decoded.height };
    assertImageDimensions(sourceDimensions);
    const resolved = (typeof sampling === 'function' ? sampling(sourceDimensions) : sampling) ?? sourceDimensions;
    const imageData = await rasterizeImage(decoded.source, resolved.width, resolved.height,
      'interpolation' in resolved && resolved.interpolation === 'nearest' ? false : true, signal);
    return decodedImageResult(file, imageData, sourceDimensions);
  } finally {
    decoded.release();
  }
}

export async function rasterizeImage(source: CanvasImageSource, width: number, height: number,
  smooth = true, signal?: AbortSignal, bounds?: { x: number; y: number; width: number; height: number }): Promise<ImageData> {
  assertImageDimensions({ width, height });
  const canvas = document.createElement('canvas');
  const tileSize = 2048;
  try {
    if (width * height <= STREAM_IMAGE_PIXELS && width <= 16384 && height <= 16384) {
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error(t('error.imageCanvas'));
      context.imageSmoothingEnabled = smooth;
      context.drawImage(source, bounds?.x ?? 0, bounds?.y ?? 0, bounds?.width ?? width, bounds?.height ?? height);
      return context.getImageData(0, 0, width, height);
    }
    const pixels = new Uint8ClampedArray(width * height * 4);
    canvas.width = Math.min(tileSize, width); canvas.height = Math.min(tileSize, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error(t('error.imageCanvas'));
    context.imageSmoothingEnabled = smooth;
    for (let y = 0; y < height; y += tileSize) for (let x = 0; x < width; x += tileSize) {
      signal?.throwIfAborted();
      const w = Math.min(tileSize, width - x), h = Math.min(tileSize, height - y);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, (bounds?.x ?? 0) - x, (bounds?.y ?? 0) - y, bounds?.width ?? width, bounds?.height ?? height);
      const tile = context.getImageData(0, 0, w, h).data;
      for (let row = 0; row < h; row++) pixels.set(tile.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * width + x) * 4);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    signal?.throwIfAborted();
    return new ImageData(pixels, width, height);
  } finally { canvas.width = canvas.height = 0; }
}

function decodedImageResult(file: File, imageData: ImageData, original: ImageDimensions): DecodedImageData {
  const blob = file.slice(0, file.size, file.type || "application/octet-stream");
  return { imageData, dataUrl: URL.createObjectURL(blob), blob, original };
}

function isPngFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.toLowerCase() === "image/png" || file.name.toLowerCase().endsWith(".png");
}

export async function imageDataToPngAsset(image: ImageData, signal?: AbortSignal): Promise<{ dataUrl: string; blob: Blob }> {
  const blob = image.width * image.height > STREAM_IMAGE_PIXELS
    ? await encodePngStream(image, IMAGE_FILE_LIMITS.maxBytes, signal) : await encodePngImage(image);
  signal?.throwIfAborted();
  return { dataUrl: URL.createObjectURL(blob), blob };
}

async function encodePngImage(image: ImageData): Promise<Blob> {
  try {
    return await encodePngImageInWorker(image);
  } catch {
    return encodePngImageOnCanvas(image);
  }
}

async function encodePngImageOnCanvas(image: ImageData): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("error.imageCanvas"));
    context.putImageData(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error(t("error.canvasEncode", { type: "image/png" })));
      }, "image/png");
    });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

interface DecodedImageFile {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decodeImageFile(
  file: File,
  headerDimensions: ImageDimensions | null,
  sampling?: ImageSampling
): Promise<DecodedImageFile> {
  if (headerDimensions && typeof createImageBitmap === "function") {
    const resolvedSampling = typeof sampling === "function" ? sampling(headerDimensions) : sampling;
    try {
      const bitmap = await createImageBitmap(file, resolvedSampling ? {
        resizeWidth: resolvedSampling.width,
        resizeHeight: resolvedSampling.height,
        resizeQuality: resolvedSampling.interpolation === "nearest" ? "pixelated" : "high"
      } : undefined);
      let released = false;
      return {
        source: bitmap,
        width: headerDimensions.width,
        height: headerDimensions.height,
        release: () => {
          if (released) return;
          released = true;
          bitmap.close();
        }
      };
    } catch {
      
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    let released = false;
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => {
        if (released) return;
        released = true;
        image.src = "";
        URL.revokeObjectURL(url);
      }
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const cleanup = (): void => {
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
    };
    const timer = window.setTimeout(() => {
      cleanup();
      image.src = "";
      reject(new Error(t("error.imageDecodeTimeout")));
    }, 15000);
    image.onload = () => {
      cleanup();
      resolve(image);
    };
    image.onerror = () => {
      cleanup();
      reject(new Error(t("error.imageDecode")));
    };
    image.src = source;
  });
}

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return blob.arrayBuffer();
}

export type SaveTarget =
  | { kind: "desktop"; token: string; filePath: string }
  | { kind: "browser"; defaultPath: string };

export type EditableMapSourceKind = "package" | "game-project";
export type OpenProjectSelectionKind = "file" | "directory";

export interface EditableMapSource {
  token: string;
  kind: EditableMapSourceKind;
  filePath: string;
  displayName: string;
  mapIds: number[];
}

export interface EditableMapSourceOpenResult {
  source: EditableMapSource;
  archive?: Uint8Array;
  files?: Array<{ name: string; data: Uint8Array }>;
}

export type OpenMapProjectResult =
  | {
      mode: "project";
      filePath: string;
      displayName: string;
      archive: Uint8Array;
    }
  | ({ mode: "editable-source" } & EditableMapSourceOpenResult);

export interface EditableMapWriteResult {
  kind: EditableMapSourceKind;
  filePath: string;
  backupPath: string;
  mapIds: number[];
  replacedFileCount: number;
  revealToken: string;
  backupRevealToken: string;
}

export interface SavedFile {
  filePath: string;
  revealToken: string | null;
}

export function editableMapSourceSupported(): boolean {
  const desktop = window.wc2Desktop;
  return Boolean(
    desktop?.openMapProject
    && desktop.beginEditableMapWrite
    && desktop.writeEditableMapChunk
    && desktop.finishEditableMapWrite
    && desktop.abortEditableMapWrite
    && desktop.releaseEditableMapSource
  );
}

export async function chooseOpenMapProject(
  selectionKind: OpenProjectSelectionKind
): Promise<OpenMapProjectResult | null> {
  const open = window.wc2Desktop?.openMapProject;
  if (!open) throw new Error(t("error.desktopBridgeUnavailable"));
  const result = await open({ selectionKind, locale: getLocale() });
  if (!result) return null;
  if (result.mode === "project") {
    return { ...result, archive: toUint8Array(result.archive) };
  }
  return {
    mode: result.mode,
    source: {
      ...result.source,
      mapIds: [...result.source.mapIds]
    },
    ...(result.archive ? { archive: toUint8Array(result.archive) } : {}),
    ...(result.files ? {
      files: result.files.map((file) => ({ name: file.name, data: toUint8Array(file.data) }))
    } : {})
  };
}

export async function writeEditableMapSource(
  content: Blob | ((write: (chunk: ArrayBuffer) => Promise<void>) => Promise<Blob>),
  sourceToken: string,
  signal?: AbortSignal,
  beforeCommit?: () => void
): Promise<EditableMapWriteResult> {
  const desktop = window.wc2Desktop;
  const begin = desktop?.beginEditableMapWrite?.bind(desktop);
  const writeChunk = desktop?.writeEditableMapChunk?.bind(desktop);
  const finish = desktop?.finishEditableMapWrite?.bind(desktop);
  const abort = desktop?.abortEditableMapWrite?.bind(desktop);
  if (!begin || !writeChunk || !finish || !abort) {
    throw new Error(t("error.desktopBridgeUnavailable"));
  }
  throwIfAborted(signal);
  const writeId = await begin({ token: sourceToken, locale: getLocale() });
  try {
    const send = async (data: ArrayBuffer): Promise<void> => {
      throwIfAborted(signal);
      await writeChunk({ writeId, locale: getLocale(), data });
    };
    if (typeof content === "function") await content(send);
    else for (let offset = 0; offset < content.size; offset += DESKTOP_WRITE_CHUNK_BYTES) {
      await send(await content.slice(offset, offset + DESKTOP_WRITE_CHUNK_BYTES).arrayBuffer());
    }
    throwIfAborted(signal);
    beforeCommit?.();
    return await finish(writeId);
  } catch (error) {
    await abort(writeId).catch(() => false);
    throw error;
  }
}

export async function releaseEditableMapSource(token: string): Promise<void> {
  await window.wc2Desktop?.releaseEditableMapSource?.(token).catch(() => false);
}

function toUint8Array(value: ArrayBuffer | Uint8Array): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException(t("error.operationCanceled"), "AbortError");
}

function saveDialogOptions(defaultPath: string, title: string, extensions: string[]): Wc2DesktopSaveDialogOptions {
  return {
    title,
    defaultPath,
    filters: [{ name: title, extensions }],
    locale: getLocale()
  };
}

export async function chooseSaveTarget(defaultPath: string, title: string, extensions: string[]): Promise<SaveTarget | null> {
  const desktop = window.wc2Desktop;
  if (!desktop) return { kind: "browser", defaultPath };
  const target = await desktop.chooseSaveFile(saveDialogOptions(defaultPath, title, extensions));
  return target ? { kind: "desktop", ...target } : null;
}

export function chooseProjectSaveTarget(project: MapProject): Promise<SaveTarget | null> {
  return chooseSaveTarget(projectFileName(project), t("desktop.mapProject"), ["wc2map"]);
}

export async function writeGeneratedSaveTarget(
  target: SaveTarget,
  generate: (writeChunk?: (chunk: ArrayBuffer) => Promise<void>) => Promise<Blob>,
  signal?: AbortSignal
): Promise<SavedFile> {
  const desktop = window.wc2Desktop;
  if (target.kind !== "desktop" || !desktop?.beginChosenFileWrite || !desktop.writeChosenFileChunk
    || !desktop.finishChosenFileWrite || !desktop.abortChosenFileWrite) {
    return writeSaveTarget(await generate(), target, signal);
  }
  throwIfAborted(signal);
  const writeId = await desktop.beginChosenFileWrite({ token: target.token, locale: getLocale() });
  try {
    await generate(async data => {
      throwIfAborted(signal);
      await desktop.writeChosenFileChunk!({ writeId, data });
    });
    throwIfAborted(signal);
    return await desktop.finishChosenFileWrite(writeId);
  } catch (error) {
    await desktop.abortChosenFileWrite(writeId).catch(() => false);
    throw error;
  }
}

export async function writeSaveTarget(blob: Blob, target: SaveTarget, signal?: AbortSignal): Promise<SavedFile> {
  throwIfAborted(signal);
  if (target.kind === "browser") {
    triggerDownload(blob, target.defaultPath);
    return { filePath: target.defaultPath, revealToken: null };
  }
  const desktop = window.wc2Desktop;
  if (!desktop) throw new Error(t("error.desktopBridgeUnavailable"));
  if (
    desktop.beginChosenFileWrite &&
    desktop.writeChosenFileChunk &&
    desktop.finishChosenFileWrite &&
    desktop.abortChosenFileWrite
  ) {
    const writeId = await desktop.beginChosenFileWrite({ token: target.token, locale: getLocale() });
    try {
      for (let offset = 0; offset < blob.size; offset += DESKTOP_WRITE_CHUNK_BYTES) {
        throwIfAborted(signal);
        await desktop.writeChosenFileChunk({
          writeId,
          data: await blob.slice(offset, Math.min(blob.size, offset + DESKTOP_WRITE_CHUNK_BYTES)).arrayBuffer()
        });
      }
      throwIfAborted(signal);
      return await desktop.finishChosenFileWrite(writeId);
    } catch (error) {
      await desktop.abortChosenFileWrite(writeId).catch(() => false);
      throw error;
    }
  }
  const data = await blobToArrayBuffer(blob);
  throwIfAborted(signal);
  return desktop.writeChosenFile({
    token: target.token,
    locale: getLocale(),
    data
  });
}

export async function discardSaveTarget(target: SaveTarget): Promise<void> {
  if (target.kind !== "desktop") return;
  await window.wc2Desktop?.discardChosenFile(target.token).catch(() => false);
}

export async function revealSavedFile(revealToken: string): Promise<void> {
  const desktop = window.wc2Desktop;
  if (!desktop) throw new Error(t("error.desktopBridgeUnavailable"));
  await desktop.revealSavedFile({ token: revealToken, locale: getLocale() });
}

export async function handoffSavedMapPackage(revealToken: string): Promise<Wc2DesktopMapHandoff> {
  const desktop = window.wc2Desktop;
  if (!desktop?.handoffMapPackage) throw new Error(t("error.desktopBridgeUnavailable"));
  return desktop.handoffMapPackage({ token: revealToken, locale: getLocale() });
}

export async function getDefaultExportDirectory(): Promise<string | null> {
  return window.wc2Desktop?.getExportDirectory() ?? null;
}

export async function chooseDefaultExportDirectory(): Promise<string | null> {
  const desktop = window.wc2Desktop;
  if (!desktop) throw new Error(t("error.desktopBridgeUnavailable"));
  return desktop.chooseExportDirectory({ locale: getLocale() });
}

export async function saveBlob(blob: Blob, defaultPath: string, title: string, extensions: string[]): Promise<void> {
  if (window.wc2Desktop) {
    const target = await chooseSaveTarget(defaultPath, title, extensions);
    if (!target) return;
    try {
      await writeSaveTarget(blob, target);
    } finally {
      await discardSaveTarget(target);
    }
    return;
  }
  triggerDownload(blob, defaultPath);
}

export async function saveProject(project: MapProject, target: SaveTarget): Promise<SavedFile> {
  return writeGeneratedSaveTarget(target, writeChunk => createProjectArchive(project, writeChunk ? { writeChunk } : {}));
}

function projectFileName(project: MapProject): string {
  return `${project.name.replace(/[\\/:*?"<>|]+/g, "-")}.wc2map`;
}
