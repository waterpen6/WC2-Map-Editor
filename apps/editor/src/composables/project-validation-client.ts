import { validateProject, type ValidationIssue } from "@wc2/validation";
import {
  createTransferableProjectSnapshot,
  restoreTransferableProjectSnapshot
} from "../services/project-worker-snapshot";
import type { MapProject } from "@wc2/domain";
import { getLocale, t } from "@wc2/i18n";
import type {
  ProjectValidationRequest,
  ProjectValidationResponse
} from "../workers/project-validation-protocol";

interface PendingValidation {
  requestId: number;
  resolve: (issues: ValidationIssue[] | null) => void;
  reject: (error: Error) => void;
}

export class ProjectValidationWorkerClient {
  private nextRequestId = 0;
  private preparingRequestId: number | null = null;
  private worker: Worker | null = null;
  private pending: PendingValidation | null = null;

  async request(
    project: MapProject,
    isCurrent: () => boolean = () => true
  ): Promise<ValidationIssue[] | null> {
    this.cancel();
    const requestId = ++this.nextRequestId;
    this.preparingRequestId = requestId;
    const snapshot = await createTransferableProjectSnapshot(
      project,
      () => this.preparingRequestId === requestId && isCurrent(),
      { includeAssetData: false }
    );
    if (!snapshot || this.preparingRequestId !== requestId || !isCurrent()) return null;
    this.preparingRequestId = null;
    if (typeof Worker === "undefined") {
      return validateProject(restoreTransferableProjectSnapshot(snapshot.project));
    }
    return new Promise((resolve, reject) => {
      this.pending = { requestId, resolve, reject };
      const request: ProjectValidationRequest = { requestId, locale: getLocale(), project: snapshot.project };
      this.ensureWorker().postMessage(request, snapshot.transfer);
    });
  }

  cancel(): void {
    this.preparingRequestId = null;
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;
    this.worker?.terminate();
    this.worker = null;
    pending.resolve(null);
  }

  dispose(): void {
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("../workers/project-validation.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = this.onMessage;
    worker.onerror = this.onError;
    this.worker = worker;
    return worker;
  }

  private readonly onMessage = (event: MessageEvent<ProjectValidationResponse>): void => {
    const pending = this.pending;
    const response = event.data;
    if (!pending || response.requestId !== pending.requestId) return;
    this.pending = null;
    if (response.ok) pending.resolve(response.issues);
    else pending.reject(new Error(response.message));
  };

  private readonly onError = (): void => {
    const pending = this.pending;
    this.pending = null;
    this.worker?.terminate();
    this.worker = null;
    pending?.reject(new Error(t("error.workerProjectValidationThread")));
  };
}
