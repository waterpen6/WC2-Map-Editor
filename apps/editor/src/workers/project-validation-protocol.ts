import type { Locale } from "@wc2/i18n";
import type { ValidationIssue } from "@wc2/validation";
import type { TransferableMapProject } from "../services/project-worker-snapshot";

export interface ProjectValidationRequest {
  requestId: number;
  locale: Locale;
  project: TransferableMapProject;
}

export type ProjectValidationResponse =
  | { requestId: number; ok: true; issues: ValidationIssue[] }
  | { requestId: number; ok: false; message: string };
