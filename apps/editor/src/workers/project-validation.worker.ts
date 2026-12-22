import { setLocale, t } from "@wc2/i18n";
import { validateProject } from "@wc2/validation";
import { restoreTransferableProjectSnapshot } from "../services/project-worker-snapshot";
import type {
  ProjectValidationRequest,
  ProjectValidationResponse
} from "./project-validation-protocol";

interface WorkerContext {
  onmessage: ((event: MessageEvent<ProjectValidationRequest>) => void) | null;
  postMessage(message: ProjectValidationResponse): void;
}

const context = self as unknown as WorkerContext;

context.onmessage = (event) => {
  const { requestId, locale, project } = event.data;
  setLocale(locale);
  try {
    context.postMessage({
      requestId,
      ok: true,
      issues: validateProject(restoreTransferableProjectSnapshot(project))
    });
  } catch {
    context.postMessage({
      requestId,
      ok: false,
      message: t("error.workerProjectValidationThread")
    });
  }
};
