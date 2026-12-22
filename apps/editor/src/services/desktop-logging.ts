import type { App } from "vue";

type LogLevel = "debug" | "info" | "warn" | "error";

export function writeDesktopLog(
  level: LogLevel,
  event: string,
  message = "",
  context: Record<string, unknown> = {}
): void {
  if (typeof window === "undefined") return;
  window.wc2Desktop?.writeLog({ level, event, message, context });
}

export function writeDesktopError(
  event: string,
  error: unknown,
  context: Record<string, unknown> = {}
): void {
  writeDesktopLog("error", event, errorMessage(error), {
    ...context,
    error: serializeError(error)
  });
}

export function initializeDesktopLogging(app: App): void {
  window.addEventListener("error", (event) => {
    writeDesktopError("renderer.window_error", event.error ?? event.message, {
      filename: event.filename,
      lineNumber: event.lineno,
      columnNumber: event.colno
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    writeDesktopError("renderer.unhandled_rejection", event.reason);
  });
  app.config.errorHandler = (error, _instance, info) => {
    writeDesktopError("renderer.vue_error", error, { info });
    if (import.meta.env.DEV) console.error(error);
  };
  writeDesktopLog("info", "renderer.initialized", "Renderer logging initialized", {
    locale: document.documentElement.lang
  });
}

function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack ?? "" };
  }
  return { name: "Error", message: errorMessage(error), stack: "" };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}
