import type { MapProject } from "@wc2/domain";
import { getLocale, t } from "@wc2/i18n";
import { createTransferableProjectSnapshot } from "./project-worker-snapshot";
import {
  writeLatestTransferableAutosave,
  type ProjectAutosave
} from "./project-autosave-storage";
import type {
  ProjectAutosaveRequest,
  ProjectAutosaveResponse
} from "../workers/project-autosave-protocol";

export {
  deleteAutosave,
  loadAutosave,
  loadAutosaveHistory,
  loadLatestAutosave,
  type ProjectAutosave,
  type ProjectAutosaveSummary
} from "./project-autosave-storage";

interface PendingAutosave {
  requestId: number;
  resolve: (savedAt: string | null) => void;
  reject: (error: Error) => void;
}

let nextRequestId = 0;
let worker: Worker | null = null;
let pending: PendingAutosave | null = null;
let timeout: ReturnType<typeof setTimeout> | undefined;

export async function saveLatestAutosave(
  project: MapProject,
  isCurrent: () => boolean = () => true
): Promise<ProjectAutosave | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const snapshot = await createTransferableProjectSnapshot(project, isCurrent);
    if (!snapshot || !isCurrent()) return null;
    if (typeof Worker === "undefined" || attempt > 0) {
      const record = await writeLatestTransferableAutosave(snapshot.project);
      return { project, savedAt: record.savedAt };
    }
    const requestId = ++nextRequestId;
    try {
      const savedAt = await new Promise<string | null>((resolve, reject) => {
        pending = { requestId, resolve, reject };
        timeout = setTimeout(() => {
          if (pending?.requestId !== requestId) return;
          pending = null;
          worker?.terminate(); worker = null;
          reject(new Error('自动存档长时间没有完成，已停止重复保存并保留当前草稿，请重试保存。'));
        }, 120_000);
        const request: ProjectAutosaveRequest = { requestId, locale: getLocale(), project: snapshot.project };
        try { ensureWorker().postMessage(request, snapshot.transfer); }
        catch (error) {
          pending = null; worker?.terminate(); worker = null;
          clearTimeout(timeout);
          reject(error);
        }
      });
      
      return savedAt ? { project, savedAt } : null;
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'AutosaveWorkerError') throw error;
    }
  }
  return null;
}

export function cancelPendingAutosave(): void {
  clearTimeout(timeout);
  const current = pending;
  pending = null;
  worker?.terminate();
  worker = null;
  current?.resolve(null);
}

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("../workers/project-autosave.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<ProjectAutosaveResponse>) => {
      const response = event.data;
      if (!pending || pending.requestId !== response.requestId) return;
      clearTimeout(timeout);
      const current = pending;
      pending = null;
      worker?.terminate();
      worker = null;
      if (response.ok) current.resolve(response.savedAt);
      else {
        const error = new Error(response.message);
        error.name = response.name;
        if (response.stack) error.stack = response.stack;
        current.reject(error);
      }
  };
  const failWorker = (message: string) => {
    clearTimeout(timeout);
    const current = pending;
    pending = null;
    worker?.terminate();
    worker = null;
    const error = new Error(message);
    error.name = 'AutosaveWorkerError';
    current?.reject(error);
  };
  worker.onerror = event => { event.preventDefault(); failWorker(event.message || t('error.autosaveWrite')); };
  worker.onmessageerror = () => failWorker(t('error.autosaveWrite'));
  return worker;
}
