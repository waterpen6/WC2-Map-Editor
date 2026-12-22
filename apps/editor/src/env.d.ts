interface Wc2DesktopSaveDialogOptions {
  title: string;
  defaultPath: string;
  filters: Array<{ name: string; extensions: string[] }>;
  locale: "zh-CN" | "en-US";
}

interface Wc2DesktopChosenFile {
  token: string;
  filePath: string;
}

interface Wc2DesktopSavedFile {
  filePath: string;
  revealToken: string;
}

type Wc2DesktopEditableMapSourceKind = "package" | "game-project";

interface Wc2DesktopEditableMapSource {
  token: string;
  kind: Wc2DesktopEditableMapSourceKind;
  filePath: string;
  displayName: string;
  mapIds: number[];
}

interface Wc2DesktopEditableMapSourceResult {
  source: Wc2DesktopEditableMapSource;
  archive?: ArrayBuffer | Uint8Array;
  files?: Array<{ name: string; data: ArrayBuffer | Uint8Array }>;
}

type Wc2DesktopOpenProjectSelectionKind = "file" | "directory";

type Wc2DesktopOpenMapProjectResult =
  | {
      mode: "project";
      filePath: string;
      displayName: string;
      archive: ArrayBuffer | Uint8Array;
    }
  | ({ mode: "editable-source" } & Wc2DesktopEditableMapSourceResult);

interface Wc2DesktopEditableMapWriteResult {
  kind: Wc2DesktopEditableMapSourceKind;
  filePath: string;
  backupPath: string;
  mapIds: number[];
  replacedFileCount: number;
  revealToken: string;
  backupRevealToken: string;
}

interface Wc2DesktopMemoryUsage {
  availableProcessors?: number;
  systemTotalBytes?: number;
  systemFreeBytes?: number;
  rendererBytes?: number | null;
  workingSetBytes: number;
  privateBytes?: number;
  processCount: number;
  processes?: Array<{ type: string; workingSetBytes: number; privateBytes?: number }>;
}

interface Wc2DesktopMapHandoff {
  version: 1;
  requestId: string;
  createdAt: string;
  artifactPath: string;
  artifactBytes: number;
  sha256: string;
  format: "native-package-v3" | "native-package-v4";
}

type Wc2DesktopLogLevel = "debug" | "info" | "warn" | "error";
type Wc2DesktopLogStorage = "custom" | "installation" | "userData" | "temporary";

interface Wc2DesktopLogSettings {
  maxFileBytes: number;
  maxFiles: number;
  maxTotalBytes: number;
  maxAgeDays: number;
}

interface Wc2DesktopLogStatus {
  directory: string;
  configuredDirectory: string | null;
  storage: Wc2DesktopLogStorage;
  fileCount: number;
  totalBytes: number;
  currentFileName: string | null;
  maxFileBytes: number;
  maxFiles: number;
  maxTotalBytes: number;
  maxAgeDays: number;
  limits: {
    maxFileBytes: { min: number; max: number };
    maxFiles: { min: number; max: number };
    maxTotalBytes: { min: number; max: number };
    maxAgeDays: { min: number; max: number };
  };
  configurationError: string | null;
  lastWriteError: string | null;
}

interface Wc2DesktopLogExportResult {
  filePath: string;
  recordCount: number;
  skippedLines: number;
  bytesWritten: number;
}

interface Window {
  wc2Desktop?: {
    openNativeExport?(id: string): Promise<void>;
    closeNativeExport?(id: string): Promise<void>;
    calculateImagePreview?(id: string, data: ArrayBuffer): Promise<ArrayBuffer>;
    decodeImagePixels?(id: string, data: ArrayBuffer): Promise<ArrayBuffer>;
    cancelImageDecode?(id: string): Promise<boolean>;
    cancelImagePreview?(id: string): Promise<boolean>;
    calculateMapTopology?(id: string, data: ArrayBuffer): Promise<ArrayBuffer>;
    cancelMapTopology?(id: string): Promise<boolean>;
    onCloseRequested?(callback: () => Promise<boolean>): () => void;
    getAppInfo?(): Promise<{ version: string; semanticVersion: string; installationId: string }>;
    getMemoryUsage(): Promise<Wc2DesktopMemoryUsage>;
    reclaimExportMemory?(pressure: boolean): Promise<void>;
    setNativeTheme?(theme: "dark" | "light"): void;
    writeLog(body: {
      level: Wc2DesktopLogLevel;
      event: string;
      message?: string;
      context?: Record<string, unknown>;
    }): void;
    getLogStatus(): Promise<Wc2DesktopLogStatus>;
    updateLogSettings(body: Wc2DesktopLogSettings & { locale: "zh-CN" | "en-US" }): Promise<Wc2DesktopLogStatus>;
    chooseLogDirectory(body: Wc2DesktopLogSettings & { locale: "zh-CN" | "en-US" }): Promise<Wc2DesktopLogStatus | null>;
    resetLogDirectory(body: Wc2DesktopLogSettings & { locale: "zh-CN" | "en-US" }): Promise<Wc2DesktopLogStatus>;
    revealLogDirectory(body: { locale: "zh-CN" | "en-US" }): Promise<boolean>;
    exportLogs(body: {
      locale: "zh-CN" | "en-US";
      startTime: string;
      endTime: string;
    }): Promise<Wc2DesktopLogExportResult | null>;
    saveFile(body: Wc2DesktopSaveDialogOptions & {
      data: ArrayBuffer | Uint8Array;
    }): Promise<string | null>;
    chooseSaveFile(body: Wc2DesktopSaveDialogOptions): Promise<Wc2DesktopChosenFile | null>;
    openMapProject?(body: {
      selectionKind: Wc2DesktopOpenProjectSelectionKind;
      locale: "zh-CN" | "en-US";
    }): Promise<Wc2DesktopOpenMapProjectResult | null>;
    beginEditableMapWrite?(body: {
      token: string;
      locale: "zh-CN" | "en-US";
    }): Promise<string>;
    writeEditableMapChunk?(body: {
      writeId: string;
      locale: "zh-CN" | "en-US";
      data: ArrayBuffer | Uint8Array;
    }): Promise<number>;
    finishEditableMapWrite?(writeId: string): Promise<Wc2DesktopEditableMapWriteResult>;
    abortEditableMapWrite?(writeId: string): Promise<boolean>;
    releaseEditableMapSource?(token: string): Promise<boolean>;
    inspectEditableMapSource?(body: { token: string; locale: "zh-CN" | "en-US" }): Promise<{ writing: boolean; changed: boolean; fingerprint: string }>;
    reloadEditableMapSource?(body: { token: string; locale: "zh-CN" | "en-US" }): Promise<Wc2DesktopEditableMapSourceResult>;
    writeChosenFile(body: {
      token: string;
      locale: "zh-CN" | "en-US";
      data: ArrayBuffer | Uint8Array;
    }): Promise<Wc2DesktopSavedFile>;
    beginChosenFileWrite?(body: {
      token: string;
      locale: "zh-CN" | "en-US";
    }): Promise<string>;
    writeChosenFileChunk?(body: {
      writeId: string;
      data: ArrayBuffer | Uint8Array;
    }): Promise<number>;
    finishChosenFileWrite?(writeId: string): Promise<Wc2DesktopSavedFile>;
    abortChosenFileWrite?(writeId: string): Promise<boolean>;
    discardChosenFile(token: string): Promise<boolean>;
    revealSavedFile(body: { token: string; locale: "zh-CN" | "en-US" }): Promise<boolean>;
    handoffMapPackage(body: { token: string; locale: "zh-CN" | "en-US" }): Promise<Wc2DesktopMapHandoff>;
    getExportDirectory(): Promise<string | null>;
    chooseExportDirectory(body: { locale: "zh-CN" | "en-US" }): Promise<string | null>;
  };
}
