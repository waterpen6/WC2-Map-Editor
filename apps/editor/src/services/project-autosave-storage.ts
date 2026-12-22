import { cloneProject, type MapProject } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { writeDesktopLog } from './desktop-logging';
import { decodeAutosaveBuffers, encodeAutosaveBuffers, type BinaryAutosaveProject } from './project-autosave-binary';
import {
  restoreTransferableProjectSnapshotAsync,
  type TransferableMapProject
} from "./project-worker-snapshot";

const DATABASE_NAME = "wc2-map-editor";
const DATABASE_VERSION = 1;
const STORE_NAME = "autosaves";
const LATEST_KEY = "latest";
const PROJECT_KEY_PREFIX = "project:";
const SUMMARY_KEY_PREFIX = "summary:";

export interface ProjectAutosave {
  project: MapProject;
  savedAt: string;
}

export interface ProjectAutosaveSummary {
  projectId: string;
  name: string;
  mapCount: number;
  savedAt: string;
}

interface PackedProjectAutosave {
  kind: "packed-project-autosave";
  project: TransferableMapProject;
  savedAt: string;
}

interface BinaryProjectAutosave extends BinaryAutosaveProject {
  kind: 'binary-project-autosave';
  savedAt: string;
}

type StoredProjectAutosave = ProjectAutosave | PackedProjectAutosave | BinaryProjectAutosave;

interface LatestAutosavePointer {
  kind: "latest-pointer";
  projectId: string;
}

interface StoredAutosaveSummary extends ProjectAutosaveSummary {
  kind: "project-summary";
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error(t("error.autosaveUnsupported")));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    let expired = false;
    const fail = (error: Error) => { expired = true; clearTimeout(timer); reject(error); };
    const timer = setTimeout(() => fail(new Error('自动存档数据库暂时没有响应，原存档已保留，请关闭其它地图编辑器窗口后重试。')), 30_000);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const database = request.result;
      if (expired) { database.close(); return; }
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => fail(request.error ?? new Error(t("error.autosaveDatabase")));
    request.onblocked = () => fail(new Error('自动存档数据库被其它窗口占用，原存档已保留，请关闭其它地图编辑器窗口后重试。'));
  });
}

export async function saveCompatibilityBackup(projectId: string, migration: string, archive: Blob): Promise<string> {
  const digest = async (value: Blob) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await value.arrayBuffer())),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const hash = await digest(archive);
  const key = `compatibility:${migration}:${projectId}:${hash}`;
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const existing = store.get(key);
      existing.onsuccess = () => {
        if (existing.result === undefined) store.add({ kind: 'compatibility-backup', projectId,
          migration, hash, archive, savedAt: new Date().toISOString() }, key);
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('兼容转换备份未保存，原工程已保留。'));
    });
    const saved = await readStoreValue(database, key) as { archive?: Blob; hash?: string } | undefined;
    if (!(saved?.archive instanceof Blob) || saved.hash !== hash || await digest(saved.archive) !== hash) {
      throw new Error('兼容转换备份回读不一致，原工程已保留。');
    }
    return key;
  } finally { database.close(); }
}

export async function readCompatibilityBackup(key: string): Promise<Blob | null> {
  if (!key.startsWith('compatibility:')) throw new Error('无效的兼容转换备份编号');
  const database = await openDatabase();
  try {
    const saved = await readStoreValue(database, key) as { archive?: Blob; hash?: string } | undefined;
    if (!saved) return null;
    if (!(saved.archive instanceof Blob) || typeof saved.hash !== 'string' || !key.endsWith(`:${saved.hash}`)) {
      throw new Error('兼容转换备份记录不完整，原工程已保留。');
    }
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await saved.archive.arrayBuffer())),
      byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== saved.hash) throw new Error('兼容转换备份内容校验失败，原工程已保留。');
    return saved.archive;
  } finally { database.close(); }
}

export async function loadLatestAutosave(): Promise<ProjectAutosave | null> {
  const database = await openDatabase();
  try {
    const latest = await readStoreValue(database, LATEST_KEY);
    const record = isStoredProjectAutosave(latest)
      ? latest
      : isLatestPointer(latest)
        ? await readProjectRecord(database, latest.projectId)
        : null;
    return record ? hydrateAutosave(record) : null;
  } finally {
    database.close();
  }
}

export async function loadAutosave(projectId: string): Promise<ProjectAutosave | null> {
  writeDesktopLog('info', 'autosave.restore_stage', '读取旧工程自动存档', { projectId, stage: 'read' });
  const database = await openDatabase();
  try {
    const record = await readProjectRecord(database, projectId);
    if (record) return hydrateAutosave(record);
    const legacy = await readStoreValue(database, LATEST_KEY);
    return isStoredProjectAutosave(legacy) && legacy.project.id === projectId
      ? hydrateAutosave(legacy)
      : null;
  } finally {
    database.close();
  }
}

export async function loadAutosaveHistory(): Promise<ProjectAutosaveSummary[]> {
  const database = await openDatabase();
  try {
    const [storedSummaries, latest] = await Promise.all([
      readStoredSummaries(database),
      readStoreValue(database, LATEST_KEY)
    ]);
    const summaries = new Map<string, ProjectAutosaveSummary>();
    for (const candidate of storedSummaries) {
      if (!isStoredSummary(candidate)) continue;
      summaries.set(candidate.projectId, summaryFromStored(candidate));
    }
    const latestRecord = isStoredProjectAutosave(latest)
      ? latest
      : isLatestPointer(latest)
        ? await readProjectRecord(database, latest.projectId)
        : null;
    if (latestRecord) {
      const summary = summaryFromAutosave(latestRecord);
      const current = summaries.get(summary.projectId);
      if (!current || Date.parse(summary.savedAt) >= Date.parse(current.savedAt)) {
        summaries.set(summary.projectId, summary);
      }
    }
    return [...summaries.values()].sort((left, right) =>
      Date.parse(right.savedAt) - Date.parse(left.savedAt)
      || left.name.localeCompare(right.name)
    );
  } finally {
    database.close();
  }
}

export async function deleteAutosave(projectId: string): Promise<void> {
  const normalizedProjectId = projectId.trim();
  if (!normalizedProjectId) throw new Error(t("error.autosaveDelete"));
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const latestRequest = store.get(LATEST_KEY);
      latestRequest.onsuccess = () => {
        const latest = latestRequest.result;
        store.delete(projectKey(normalizedProjectId));
        store.delete(summaryKey(normalizedProjectId));
        if (
          (isLatestPointer(latest) && latest.projectId === normalizedProjectId)
          || (isStoredProjectAutosave(latest) && latest.project.id === normalizedProjectId)
        ) store.delete(LATEST_KEY);
      };
      latestRequest.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error(t("error.autosaveDelete")));
      transaction.onerror = () => reject(transaction.error ?? new Error(t("error.autosaveDelete")));
    });
  } finally {
    database.close();
  }
}

function refreshProjectBlobUrls(project: MapProject): void {
  if (typeof URL.createObjectURL !== "function") return;
  const urls = new Map<Blob, string>();
  const refresh = (asset: { blob?: Blob; dataUrl: string } | undefined): void => {
    if (!asset?.blob) return;
    let url = urls.get(asset.blob);
    if (!url) {
      url = URL.createObjectURL(asset.blob);
      urls.set(asset.blob, url);
    }
    asset.dataUrl = url;
  };
  for (const map of project.maps) {
    refresh(map.background);
    refresh(map.sourceMask);
    refresh(map.sourceColorGrid);
    refresh(map.areaTexture);
    refresh(map.oceanTexture);
    for (const entry of map.textureLibrary ?? []) refresh(entry);
    for (const asset of map.annotationAssets ?? []) refresh(asset);
    for (const layer of map.visualLayers ?? []) {
      if (layer.kind === "image") refresh(layer.asset);
    }
  }
}

export async function writeLatestAutosave(project: MapProject): Promise<ProjectAutosave> {
  const record: ProjectAutosave = { project, savedAt: new Date().toISOString() };
  await writeAutosaveRecord(record);
  return record;
}

export async function writeLatestTransferableAutosave(
  project: TransferableMapProject
): Promise<{ savedAt: string }> {
  const record: BinaryProjectAutosave = {
    kind: 'binary-project-autosave',
    ...encodeAutosaveBuffers(project),
    savedAt: new Date().toISOString()
  };
  await writeAutosaveRecord(record);
  return { savedAt: record.savedAt };
}

async function writeAutosaveRecord(record: StoredProjectAutosave): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await writeAutosaveTransaction(record);
      return;
    } catch (error) {
      const retryable = error instanceof Error && ['AbortError', 'UnknownError', 'InvalidStateError'].includes(error.name);
      if (!retryable || attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
}

async function writeAutosaveTransaction(record: StoredProjectAutosave): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      let failure: unknown;
      const latestRequest = store.get(LATEST_KEY);
      latestRequest.onsuccess = () => {
        try {
          const legacy = latestRequest.result;
          if (isStoredProjectAutosave(legacy) && legacy.project.id !== record.project.id) storeAutosave(store, legacy);
          storeAutosave(store, record);
          const pointer: LatestAutosavePointer = { kind: "latest-pointer", projectId: record.project.id };
          store.put(pointer, LATEST_KEY);
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      latestRequest.onerror = () => { failure = latestRequest.error; };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new DOMException(t("error.autosaveAbort"), 'AbortError'));
      transaction.onerror = event => { failure ??= (event.target as IDBRequest).error ?? transaction.error; };
    });
  } finally {
    database.close();
  }
}

function storeAutosave(store: IDBObjectStore, record: StoredProjectAutosave): void {
  store.put(record, projectKey(record.project.id));
  const summary: StoredAutosaveSummary = {
    kind: "project-summary",
    ...summaryFromAutosave(record)
  };
  store.put(summary, summaryKey(record.project.id));
}

function projectKey(projectId: string): string {
  return `${PROJECT_KEY_PREFIX}${projectId}`;
}

function summaryKey(projectId: string): string {
  return `${SUMMARY_KEY_PREFIX}${projectId}`;
}

function readStoreValue(database: IDBDatabase, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(key);
    const timer = setTimeout(() => {
      reject(new Error('自动存档读取长时间没有响应，原存档已保留，请重试。'));
      transaction.abort();
    }, 30_000);
    request.onsuccess = () => { clearTimeout(timer); resolve(request.result); };
    request.onerror = () => { clearTimeout(timer); reject(request.error ?? new Error(t("error.autosaveRead"))); };
    transaction.onabort = () => { clearTimeout(timer); reject(transaction.error ?? new Error(t("error.autosaveRead"))); };
  });
}

async function readProjectRecord(database: IDBDatabase, projectId: string): Promise<StoredProjectAutosave | null> {
  const value = await readStoreValue(database, projectKey(projectId));
  if (value === undefined || value === null) return null;
  if (!isStoredProjectAutosave(value) || value.project.id !== projectId) {
    throw new Error('自动存档内容或工程标识不一致，原存档已保留，请从原地图文件打开。');
  }
  return value;
}

function readStoredSummaries(database: IDBDatabase): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const range = IDBKeyRange.bound(SUMMARY_KEY_PREFIX, `${SUMMARY_KEY_PREFIX}\uffff`);
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll(range);
    request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
    request.onerror = () => reject(request.error ?? new Error(t("error.autosaveRead")));
  });
}

function isProjectAutosave(value: unknown): value is ProjectAutosave {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ProjectAutosave>;
  return Boolean(candidate.project)
    && typeof candidate.project?.id === "string"
    && typeof candidate.project?.name === "string"
    && Array.isArray(candidate.project?.maps)
    && typeof candidate.savedAt === "string";
}

function isPackedProjectAutosave(value: unknown): value is PackedProjectAutosave {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PackedProjectAutosave>;
  return candidate.kind === "packed-project-autosave"
    && Boolean(candidate.project)
    && typeof candidate.project?.id === "string"
    && typeof candidate.project?.name === "string"
    && Array.isArray(candidate.project?.maps)
    && typeof candidate.savedAt === "string";
}

function isStoredProjectAutosave(value: unknown): value is StoredProjectAutosave {
  if (!isProjectAutosave(value)) return false;
  const kind = (value as { kind?: unknown }).kind;
  if (kind !== undefined && kind !== 'packed-project-autosave' && kind !== 'binary-project-autosave') {
    throw new Error('此自动存档使用未知的存储格式，原存档已保留，请使用支持此格式的编辑器打开。');
  }
  return true;
}

function isBinaryProjectAutosave(value: unknown): value is BinaryProjectAutosave {
  return !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'binary-project-autosave' && isProjectAutosave(value);
}

function isLatestPointer(value: unknown): value is LatestAutosavePointer {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LatestAutosavePointer>;
  return candidate.kind === "latest-pointer" && typeof candidate.projectId === "string";
}

function isStoredSummary(value: unknown): value is StoredAutosaveSummary {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredAutosaveSummary>;
  return candidate.kind === "project-summary"
    && typeof candidate.projectId === "string"
    && typeof candidate.name === "string"
    && Number.isSafeInteger(candidate.mapCount)
    && typeof candidate.savedAt === "string";
}

function summaryFromAutosave(record: StoredProjectAutosave): ProjectAutosaveSummary {
  return {
    projectId: record.project.id,
    name: record.project.name,
    mapCount: record.project.maps.length,
    savedAt: record.savedAt
  };
}

function summaryFromStored(record: StoredAutosaveSummary): ProjectAutosaveSummary {
  return {
    projectId: record.projectId,
    name: record.name,
    mapCount: record.mapCount,
    savedAt: record.savedAt
  };
}

async function hydrateAutosave(record: StoredProjectAutosave): Promise<ProjectAutosave> {
  const started = performance.now();
  writeDesktopLog('info', 'autosave.restore_stage', '读取自动存档内容', {
    projectId: record.project.id, stage: 'decode', mapCount: record.project.maps.length,
    kind: 'kind' in record ? record.kind : 'legacy-project-autosave'
  });
  const project = isBinaryProjectAutosave(record)
    ? await restoreTransferableProjectSnapshotAsync(await decodeAutosaveBuffers(record))
    : isPackedProjectAutosave(record)
      ? await restoreTransferableProjectSnapshotAsync(record.project)
      : cloneProject(record.project);
  refreshProjectBlobUrls(project);
  writeDesktopLog('info', 'autosave.restore_stage', '自动存档内容已解码', {
    projectId: project.id, stage: 'decoded', elapsedMs: Math.round(performance.now() - started)
  });
  return { project, savedAt: record.savedAt };
}
