import { setLocale, t } from "@wc2/i18n";
import { writeLatestTransferableAutosave } from "../services/project-autosave-storage";
import type {
  ProjectAutosaveRequest,
  ProjectAutosaveResponse
} from "./project-autosave-protocol";

interface WorkerContext {
  onmessage: ((event: MessageEvent<ProjectAutosaveRequest>) => void) | null;
  postMessage(message: ProjectAutosaveResponse): void;
}

const context = self as unknown as WorkerContext;

context.onmessage = async (event) => {
  const { requestId, locale, project } = event.data;
  setLocale(locale);
  try {
    const record = await writeLatestTransferableAutosave(project);
    context.postMessage({ requestId, ok: true, savedAt: record.savedAt });
  } catch (error) {
    context.postMessage({
      requestId,
      ok: false,
      message: error instanceof Error ? error.message : t("error.autosaveWrite"),
      name: error instanceof Error ? error.name : 'Error',
      ...(error instanceof Error ? { stack: error.stack } : {})
    });
  }
};
