interface PaintWork {
  priority: () => number;
  run: () => Promise<void>;
}

const work: PaintWork[] = [];
const uploads: Array<() => void> = [];
let running = 0;
let uploadFrame = 0;
const WORKER_CONCURRENCY = 2;
const UPLOAD_FRAME_BUDGET_MS = 2;


export function schedulePaintWork(priority: () => number, run: () => Promise<void>): void {
  work.push({ priority, run });
  pump();
}

function pump(): void {
  while (running < WORKER_CONCURRENCY && work.length > 0) {
    work.sort((a, b) => a.priority() - b.priority());
    const next = work.shift()!;
    running += 1;
    void next.run().finally(() => { running -= 1; pump(); });
  }
}

export function schedulePaintUpload(upload: () => void): void {
  uploads.push(upload);
  if (!uploadFrame) uploadFrame = requestAnimationFrame(flushUploads);
}

function flushUploads(): void {
  uploadFrame = 0;
  const start = performance.now();
  do {
    const upload = uploads.shift();
    if (!upload) break;
    upload();
  } while (performance.now() - start < UPLOAD_FRAME_BUDGET_MS);
  if (uploads.length > 0) uploadFrame = requestAnimationFrame(flushUploads);
}
