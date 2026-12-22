import type { Locale } from "@wc2/i18n";
import type { TransferableMapProject } from "../services/project-worker-snapshot";

export interface ProjectAutosaveRequest {
  requestId: number;
  locale: Locale;
  project: TransferableMapProject;
}

export type ProjectAutosaveResponse =
  | { requestId: number; ok: true; savedAt: string }
  | { requestId: number; ok: false; message: string; name: string; stack?: string | undefined };
