import { releaseRetainedRuntimeExports } from '@wc2/project';

const RELEASE_EVENT = "wc2:release-render-memory";
const RESTORE_EVENT = "wc2:restore-render-memory";
const BUDGET_EVENT = "wc2:render-memory-budget";
let releaseDepth = 0;

export function requestRenderMemoryRelease(): void {
  releaseRetainedRuntimeExports();
  if (releaseDepth++ === 0) document.dispatchEvent(new Event(RELEASE_EVENT));
}

export function requestRenderMemoryRestore(): void {
  if (releaseDepth === 0) return;
  if (--releaseDepth === 0) document.dispatchEvent(new Event(RESTORE_EVENT));
}

export function onRenderMemoryRelease(listener: () => void): () => void {
  document.addEventListener(RELEASE_EVENT, listener);
  return () => document.removeEventListener(RELEASE_EVENT, listener);
}

export function onRenderMemoryRestore(listener: () => void): () => void {
  document.addEventListener(RESTORE_EVENT, listener);
  return () => document.removeEventListener(RESTORE_EVENT, listener);
}

export function requestRenderBudgetChange(): void { document.dispatchEvent(new Event(BUDGET_EVENT)); }
export function onRenderBudgetChange(listener: () => void): () => void {
  document.addEventListener(BUDGET_EVENT, listener);
  return () => document.removeEventListener(BUDGET_EVENT, listener);
}
