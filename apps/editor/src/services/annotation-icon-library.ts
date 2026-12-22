import { createUid, type MapAnnotationAsset } from "@wc2/domain";
import { t } from "@wc2/i18n";

const DATABASE_NAME = "wc2-map-editor-icon-library";
const STORE_NAME = "icons";
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_BATCH_FILES = 100;
const MAX_ICON_DIMENSION = 1024;

export async function loadAnnotationIconLibrary(): Promise<MapAnnotationAsset[]> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve((request.result as MapAnnotationAsset[]).map((asset) => structuredClone(asset)));
    request.onerror = () => reject(request.error);
  });
}

export async function persistAnnotationIcons(assets: readonly MapAnnotationAsset[]): Promise<void> {
  if (assets.length === 0) return;
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    for (const asset of assets) store.put(structuredClone(asset));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function deletePersistedAnnotationIcon(id: string): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function importAnnotationIconFiles(files: readonly File[]): Promise<MapAnnotationAsset[]> {
  if (files.length > MAX_BATCH_FILES) throw new Error(t("error.annotationTooMany"));
  return Promise.all(files.map(importIconFile));
}

async function importIconFile(file: File): Promise<MapAnnotationAsset> {
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) throw new Error(t("error.annotationFileSize", { name: file.name }));
  const lower = file.name.toLowerCase();
  const isSvg = lower.endsWith(".svg") || file.type === "image/svg+xml";
  const isRaster = /\.(?:png|jpe?g|webp)$/i.test(lower)
    || /image\/(?:png|jpeg|webp)/i.test(file.type);
  if (!isSvg && !isRaster) throw new Error(t("error.annotationFileType", { name: file.name }));
  const source = isSvg ? sanitizeSvg(await file.text()) : URL.createObjectURL(file);
  try {
    const image = await loadImage(source);
    const scale = Math.min(1, MAX_ICON_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("error.annotationCanvas", { name: file.name }));
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);
    return {
      id: createUid("annotation-asset"),
      name: file.name.replace(/\.(?:svg|png|jpe?g|webp)$/i, "").slice(0, 120) || t("annotation.defaultName"),
      mimeType: "image/png",
      dataUrl: canvas.toDataURL("image/png"),
      width,
      height
    };
  } finally {
    URL.revokeObjectURL(source);
  }
}

function sanitizeSvg(source: string): string {
  const documentNode = new DOMParser().parseFromString(source, "image/svg+xml");
  if (documentNode.querySelector("parsererror") || documentNode.documentElement.tagName.toLowerCase() !== "svg") {
    throw new Error(t("error.annotationSvgInvalid"));
  }
  documentNode.querySelectorAll("script,foreignObject,iframe,object,embed,link,style").forEach((node) => node.remove());
  for (const element of documentNode.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      const unsafeReference = (name === "href" || name.endsWith(":href")) && value !== "" && !value.startsWith("#");
      if (name.startsWith("on") || unsafeReference || /(?:javascript:|https?:|data:|url\s*\()/i.test(value)) {
        element.removeAttribute(attribute.name);
      }
    }
  }
  const serialized = new XMLSerializer().serializeToString(documentNode.documentElement);
  return URL.createObjectURL(new Blob([serialized], { type: "image/svg+xml" }));
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(t("error.annotationDecode")));
    image.src = source;
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
