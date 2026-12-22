const { appendFileSync, createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const readline = require("node:readline");
const { randomUUID } = require("node:crypto");
const { DEFAULT_LOG_SETTINGS, LOG_SETTINGS_LIMITS, validateLogSettings } = require("./log-settings-store.cjs");

const LOG_POLICY = Object.freeze({
  maxFileBytes: DEFAULT_LOG_SETTINGS.maxFileBytes,
  maxFiles: DEFAULT_LOG_SETTINGS.maxFiles,
  maxTotalBytes: DEFAULT_LOG_SETTINGS.maxTotalBytes,
  maxAgeDays: DEFAULT_LOG_SETTINGS.maxAgeDays
});
const LOG_FILE_PATTERN = /^wc2-map-editor-(\d{4}-\d{2}-\d{2})-([a-f0-9]{8})-(\d{3})\.log$/;
const LOG_LEVELS = new Set(["debug", "info", "warn", "error"]);
const SENSITIVE_KEY_PATTERN = /(?:authorization|cookie|credential|password|secret|session|token)/i;
const SENSITIVE_VALUE_PATTERN = /(\b(?:authorization|cookie|credential|password|secret|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const BEARER_VALUE_PATTERN = /(\bbearer\s+)[a-zA-Z0-9._~+/=-]+/gi;
const MAX_BUFFERED_RECORDS = 500;
const MAX_QUEUED_RECORDS = 500;
const MAX_QUEUED_ERROR_RECORDS = 50;
const MAX_CONTEXT_DEPTH = 4;
const MAX_CONTEXT_KEYS = 50;
const MAX_ARRAY_ITEMS = 50;
const MAX_CONTEXT_CHARACTERS = 32_000;
const MAX_MESSAGE_LENGTH = 4_000;
const MAX_STACK_LENGTH = 12_000;

class AppLogger {
  constructor(app, policy = LOG_POLICY) {
    this.app = app;
    const settings = validateLogSettings({ ...DEFAULT_LOG_SETTINGS, ...policy, directory: null });
    this.policy = policyFromSettings(settings);
    this.configuredDirectory = settings.directory;
    this.configurationError = null;
    this.sessionId = randomUUID();
    this.sessionFileId = this.sessionId.replaceAll("-", "").slice(0, 8);
    this.appVersion = app.getVersion();
    this.directory = null;
    this.storage = null;
    this.activeFile = null;
    this.fileSequence = 0;
    this.initialized = false;
    this.initializing = null;
    this.pendingRecords = [];
    this.droppedBufferedRecords = 0;
    this.queuedRecords = 0;
    this.droppedQueuedRecords = 0;
    this.writeQueue = Promise.resolve();
    this.lastWriteError = null;
  }

  initialize() {
    if (!this.initializing) this.initializing = this.initializeStorage();
    return this.initializing;
  }

  setInitialSettings(value) {
    if (this.initialized || this.initializing) throw new Error("Log storage is already initialized");
    const settings = validateLogSettings(value);
    this.policy = policyFromSettings(settings);
    this.configuredDirectory = settings.directory;
  }

  async reconfigure(value) {
    const settings = validateLogSettings(value);
    await this.initialize();
    const operation = this.writeQueue.then(async () => {
      const previous = {
        policy: this.policy,
        configuredDirectory: this.configuredDirectory,
        configurationError: this.configurationError,
        directory: this.directory,
        storage: this.storage,
        activeFile: this.activeFile,
        fileSequence: this.fileSequence
      };
      try {
        const selection = await this.selectStorage(settings.directory, false);
        this.policy = policyFromSettings(settings);
        this.configuredDirectory = settings.directory;
        this.configurationError = null;
        this.directory = selection.directory;
        this.storage = selection.storage;
        this.activeFile = null;
        await this.pruneLogs();
        await this.appendRecord(createRecord({
          level: "info",
          event: "logs.settings_changed",
          message: "Log storage settings changed",
          context: { directory: this.directory, storage: this.storage, policy: this.policy },
          source: "main",
          sessionId: this.sessionId,
          appVersion: this.appVersion
        }));
      } catch (error) {
        this.policy = previous.policy;
        this.configuredDirectory = previous.configuredDirectory;
        this.configurationError = previous.configurationError;
        this.directory = previous.directory;
        this.storage = previous.storage;
        this.activeFile = previous.activeFile;
        this.fileSequence = previous.fileSequence;
        throw error;
      }
    });
    this.writeQueue = operation.catch((error) => this.rememberWriteFailure(error));
    await operation;
    return this.getStatus();
  }

  debug(event, message, context, source = "main") {
    this.write("debug", event, message, context, source);
  }

  info(event, message, context, source = "main") {
    this.write("info", event, message, context, source);
  }

  warn(event, message, context, source = "main") {
    this.write("warn", event, message, context, source);
  }

  error(event, error, context, source = "main") {
    const normalized = normalizeError(error);
    this.write("error", event, normalized.message, { ...context, error: normalized }, source);
  }

  critical(event, error, context, source = "main") {
    const normalized = normalizeError(error);
    const record = createRecord({
      level: "error",
      event,
      message: normalized.message,
      context: { ...context, fatal: true, error: normalized },
      source,
      sessionId: this.sessionId,
      appVersion: this.appVersion
    });
    const line = `${JSON.stringify(record)}\n`;
    if (!this.directory) {
      if (this.pendingRecords.length < MAX_BUFFERED_RECORDS) this.pendingRecords.push(record);
      try {
        process.stderr.write(line);
      } catch {
        
      }
      return;
    }
    const filePath = this.activeFile?.path ?? path.join(
      this.directory,
      `wc2-map-editor-${record.timestamp.slice(0, 10)}-${this.sessionFileId}-999.log`
    );
    try {
      appendFileSync(filePath, line, { encoding: "utf8", flag: "a" });
      if (this.activeFile?.path === filePath) this.activeFile.size += Buffer.byteLength(line);
    } catch (writeError) {
      this.rememberWriteFailure(writeError);
    }
  }

  write(level, event, message = "", context = {}, source = "main") {
    const record = createRecord({
      level,
      event,
      message,
      context,
      source,
      sessionId: this.sessionId,
      appVersion: this.appVersion
    });
    if (!this.initialized) {
      if (this.pendingRecords.length >= MAX_BUFFERED_RECORDS) {
        this.pendingRecords.shift();
        this.droppedBufferedRecords += 1;
      }
      this.pendingRecords.push(record);
      return;
    }
    this.enqueueRecord(record);
  }

  async flush() {
    await this.initialize();
    let pending;
    do {
      pending = this.writeQueue;
      await pending;
    } while (pending !== this.writeQueue);
  }

  async getStatus() {
    await this.flush();
    await this.pruneLogs();
    const files = await this.listLogFiles();
    const totalBytes = files.reduce((total, file) => total + file.size, 0);
    return {
      directory: this.directory,
      configuredDirectory: this.configuredDirectory,
      storage: this.storage,
      fileCount: files.length,
      totalBytes,
      currentFileName: this.activeFile ? path.basename(this.activeFile.path) : null,
      maxFileBytes: this.policy.maxFileBytes,
      maxFiles: this.policy.maxFiles,
      maxTotalBytes: this.policy.maxTotalBytes,
      maxAgeDays: this.policy.maxAgeDays,
      limits: LOG_SETTINGS_LIMITS,
      configurationError: this.configurationError,
      lastWriteError: this.lastWriteError
    };
  }

  async exportRange(destination, startTime, endTime) {
    await this.initialize();
    const startMs = Date.parse(startTime);
    const endMs = Date.parse(endTime);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
      throw new Error("Invalid log export time range");
    }
    const resolvedDestination = path.resolve(destination);
    if (await this.isManagedLogPath(resolvedDestination)) {
      const error = new Error("A managed log file cannot be overwritten by an export");
      error.code = "MANAGED_LOG_DESTINATION";
      throw error;
    }
    const operation = this.writeQueue.then(() => this.exportRangeLocked(
      resolvedDestination,
      new Date(startMs).toISOString(),
      new Date(endMs).toISOString(),
      startMs,
      endMs
    ));
    
    this.writeQueue = operation.catch(() => undefined);
    const result = await operation;
    this.info("logs.exported", "Log export completed", {
      recordCount: result.recordCount,
      bytesWritten: result.bytesWritten,
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString()
    });
    return result;
  }

  async isManagedLogPath(filePath) {
    if (!this.directory) return false;
    const resolvedPath = path.resolve(filePath);
    const destinationDirectory = path.dirname(resolvedPath);
    const sameDirectory = process.platform === "win32"
      ? destinationDirectory.toLowerCase() === this.directory.toLowerCase()
      : destinationDirectory === this.directory;
    if (!sameDirectory) return false;
    if (LOG_FILE_PATTERN.test(path.basename(resolvedPath).toLowerCase())) return true;
    const managedFiles = await this.listLogFiles();
    return managedFiles.some((file) => process.platform === "win32"
      ? file.path.toLowerCase() === resolvedPath.toLowerCase()
      : file.path === resolvedPath);
  }

  enqueueRecord(record) {
    const queueLimit = MAX_QUEUED_RECORDS + (record.level === "error" ? MAX_QUEUED_ERROR_RECORDS : 0);
    if (this.queuedRecords >= queueLimit) {
      this.droppedQueuedRecords += 1;
      return;
    }
    this.queuedRecords += 1;
    this.writeQueue = this.writeQueue
      .then(async () => {
        try {
          await this.appendRecord(record);
        } finally {
          this.queuedRecords -= 1;
          if (this.queuedRecords === 0 && this.droppedQueuedRecords > 0) {
            const droppedRecords = this.droppedQueuedRecords;
            await this.appendRecord(createRecord({
              level: "warn",
              event: "logs.queue_truncated",
              message: "Log write queue was truncated",
              context: { droppedRecords },
              source: "main",
              sessionId: this.sessionId,
              appVersion: this.appVersion
            }));
            this.droppedQueuedRecords -= droppedRecords;
          }
        }
      })
      .catch((error) => this.rememberWriteFailure(error));
  }

  async initializeStorage() {
    const selection = await this.selectStorage(this.configuredDirectory, true);
    this.directory = selection.directory;
    this.storage = selection.storage;
    this.configurationError = this.configuredDirectory && selection.storage !== "custom"
      ? selection.failures.find((failure) => samePath(failure.directory, this.configuredDirectory))?.error.message ?? null
      : null;

    this.initialized = true;
    await this.pruneLogs();
    const pending = this.pendingRecords.splice(0);
    for (const record of pending) this.enqueueRecord(record);
    if (this.droppedBufferedRecords > 0) {
      this.warn("logs.buffer_truncated", "Early log buffer was truncated", {
        droppedRecords: this.droppedBufferedRecords
      });
    }
    const usedFallback = this.configuredDirectory
      ? this.storage !== "custom"
      : this.storage !== "installation";
    if (usedFallback) {
      this.warn("logs.storage_fallback", "Preferred log directory is not writable; log storage was moved", {
        selectedDirectory: this.directory,
        selectedStorage: this.storage,
        failures: selection.failures
      });
    }
    this.info("logs.initialized", "Application logging initialized", {
      directory: this.directory,
      storage: this.storage,
      policy: this.policy
    });
    await this.writeQueue;
  }

  async selectStorage(configuredDirectory, allowCustomFallback) {
    const installationDirectory = this.app.isPackaged
      ? path.join(path.dirname(process.execPath), "logs")
      : path.join(this.app.getAppPath(), "logs");
    const defaults = [
      { directory: path.join(this.app.getPath("userData"), "logs"), storage: "userData" },
      { directory: installationDirectory, storage: "installation" },
      { directory: path.join(this.app.getPath("temp"), "WC2 Map Editor", "logs"), storage: "temporary" }
    ];
    const candidates = configuredDirectory
      ? [{ directory: configuredDirectory, storage: "custom" }, ...(allowCustomFallback ? defaults : [])]
      : defaults;
    const failures = [];
    const attempted = new Set();
    for (const candidate of candidates) {
      const directory = path.resolve(candidate.directory);
      const candidateKey = process.platform === "win32" ? directory.toLowerCase() : directory;
      if (attempted.has(candidateKey)) continue;
      attempted.add(candidateKey);
      try {
        await ensureWritableDirectory(directory);
        return { directory, storage: candidate.storage, failures };
      } catch (error) {
        failures.push({ directory, error: normalizeError(error) });
      }
    }
    throw new Error(`No writable log directory: ${failures.map((failure) => failure.error.message).join("; ")}`);
  }

  async appendRecord(record) {
    const line = `${JSON.stringify(record)}\n`;
    const lineBytes = Buffer.byteLength(line);
    const rotated = await this.ensureActiveFile(record.timestamp.slice(0, 10), lineBytes);
    await fs.appendFile(this.activeFile.path, line, "utf8");
    this.activeFile.size += lineBytes;
    this.lastWriteError = null;
    if (rotated) await this.pruneLogs();
  }

  async ensureActiveFile(date, lineBytes) {
    if (
      this.activeFile
      && this.activeFile.date === date
      && (this.activeFile.size === 0 || this.activeFile.size + lineBytes <= this.policy.maxFileBytes)
    ) {
      return false;
    }
    this.fileSequence += 1;
    if (this.fileSequence > 999) this.fileSequence = 1;
    const sequence = String(this.fileSequence).padStart(3, "0");
    const filePath = path.join(
      this.directory,
      `wc2-map-editor-${date}-${this.sessionFileId}-${sequence}.log`
    );
    const existing = await fs.stat(filePath).catch(() => null);
    this.activeFile = {
      date,
      path: filePath,
      size: existing?.isFile() ? existing.size : 0
    };
    return true;
  }

  async pruneLogs() {
    if (!this.directory) return;
    const cutoff = Date.now() - this.policy.maxAgeDays * 24 * 60 * 60 * 1000;
    let files = await this.listLogFiles();
    for (const file of files) {
      if (file.path === this.activeFile?.path || file.mtimeMs >= cutoff) continue;
      await fs.unlink(file.path).catch((error) => this.rememberWriteFailure(error));
    }
    files = await this.listLogFiles();
    files.sort((left, right) => right.mtimeMs - left.mtimeMs || right.name.localeCompare(left.name));
    let retainedFiles = 0;
    let retainedBytes = 0;
    for (const file of files) {
      const isActive = file.path === this.activeFile?.path;
      const withinLimits = retainedFiles < this.policy.maxFiles
        && retainedBytes + file.size <= this.policy.maxTotalBytes;
      if (isActive || withinLimits) {
        retainedFiles += 1;
        retainedBytes += file.size;
        continue;
      }
      await fs.unlink(file.path).catch((error) => this.rememberWriteFailure(error));
    }
  }

  async listLogFiles() {
    if (!this.directory) return [];
    const entries = await fs.readdir(this.directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !LOG_FILE_PATTERN.test(entry.name)) continue;
      const filePath = path.join(this.directory, entry.name);
      const stat = await fs.lstat(filePath).catch(() => null);
      if (!stat?.isFile() || stat.isSymbolicLink()) continue;
      files.push({ name: entry.name, path: filePath, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    return files;
  }

  async exportRangeLocked(destination, startTime, endTime, startMs, endMs) {
    const files = await this.listLogFiles();
    files.sort((left, right) => left.name.localeCompare(right.name));
    const destinationDirectory = path.dirname(destination);
    const temporaryPath = path.join(
      destinationDirectory,
      `.${path.basename(destination)}.${randomUUID()}.tmp`
    );
    let handle = null;
    let recordCount = 0;
    let skippedLines = 0;
    try {
      handle = await fs.open(temporaryPath, "wx");
      await handle.write(`${JSON.stringify({
        recordType: "export-metadata",
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        startTime,
        endTime,
        sourceFileCount: files.length
      })}\n`);
      for (const file of files) {
        const input = createReadStream(file.path, { encoding: "utf8" });
        const lines = readline.createInterface({ input, crlfDelay: Infinity });
        try {
          for await (const line of lines) {
            if (!line) continue;
            let record;
            try {
              record = JSON.parse(line);
            } catch {
              skippedLines += 1;
              continue;
            }
            const timestamp = Date.parse(String(record.timestamp || ""));
            if (!Number.isFinite(timestamp) || timestamp < startMs || timestamp > endMs) continue;
            await handle.write(`${line}\n`);
            recordCount += 1;
          }
        } finally {
          lines.close();
          input.destroy();
        }
      }
      await handle.sync();
      await handle.close();
      handle = null;
      await replaceFile(temporaryPath, destination);
      const stat = await fs.stat(destination);
      return { filePath: destination, recordCount, skippedLines, bytesWritten: stat.size };
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await fs.unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  rememberWriteFailure(error) {
    const normalized = normalizeError(error);
    this.lastWriteError = normalized.message;
    try {
      process.stderr.write(`[app-logger] ${normalized.message}\n`);
    } catch {
      
    }
  }
}

function policyFromSettings(settings) {
  return Object.freeze({
    maxFileBytes: settings.maxFileBytes,
    maxFiles: settings.maxFiles,
    maxTotalBytes: settings.maxTotalBytes,
    maxAgeDays: settings.maxAgeDays
  });
}

function samePath(left, right) {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

async function ensureWritableDirectory(directory) {
  await fs.mkdir(directory, { recursive: true });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Log path is not a regular directory");
  const probePath = path.join(directory, `.write-probe-${randomUUID()}`);
  let handle = null;
  try {
    handle = await fs.open(probePath, "wx");
    await handle.write("ok");
    await handle.sync();
  } finally {
    await handle?.close().catch(() => undefined);
    await fs.unlink(probePath).catch(() => undefined);
  }
}

async function replaceFile(temporaryPath, destination) {
  try {
    await fs.rename(temporaryPath, destination);
  } catch (error) {
    if (!error || !["EACCES", "EEXIST", "EPERM"].includes(error.code)) throw error;
    await fs.copyFile(temporaryPath, destination);
    await fs.unlink(temporaryPath);
  }
}

function createRecord({ level, event, message, context, source, sessionId, appVersion }) {
  return {
    recordType: "log",
    formatVersion: 1,
    timestamp: new Date().toISOString(),
    level: LOG_LEVELS.has(level) ? level : "info",
    process: source === "renderer" ? "renderer" : "main",
    event: normalizeEventName(event),
    message: truncate(redactText(String(message || "")), MAX_MESSAGE_LENGTH),
    sessionId,
    appVersion,
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    context: sanitizeValue(context, "context", 0, new WeakSet(), { remaining: MAX_CONTEXT_CHARACTERS })
  };
}

function normalizeEventName(value) {
  const normalized = String(value || "event.unknown").replace(/[^a-zA-Z0-9._:-]+/g, "_");
  return normalized.slice(0, 96) || "event.unknown";
}

function normalizeError(value) {
  if (value instanceof Error) {
    return {
      name: truncate(value.name || "Error", 120),
      message: truncate(redactText(value.message || value.name || "Unknown error"), MAX_MESSAGE_LENGTH),
      stack: truncate(redactText(value.stack || ""), MAX_STACK_LENGTH)
    };
  }
  return {
    name: "Error",
    message: truncate(typeof value === "string" ? value : safeStringify(value), MAX_MESSAGE_LENGTH),
    stack: ""
  };
}

function sanitizeValue(value, key, depth, seen, budget) {
  if (budget.remaining <= 0) return "[TRUNCATED]";
  budget.remaining -= 4;
  if (SENSITIVE_KEY_PATTERN.test(key)) return "[REDACTED]";
  if (value === null || value === undefined || typeof value === "boolean") return value ?? null;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string") {
    return budgetedString(value, budget, key === "stack" ? MAX_STACK_LENGTH : MAX_MESSAGE_LENGTH);
  }
  if (typeof value === "bigint") return budgetedString(String(value), budget);
  if (value instanceof Error) {
    const normalized = normalizeError(value);
    budget.remaining -= JSON.stringify(normalized).length;
    return normalized;
  }
  if (value instanceof Date) {
    return budgetedString(Number.isFinite(value.getTime()) ? value.toISOString() : "Invalid Date", budget);
  }
  if (value instanceof ArrayBuffer) return budgetedString(`[ArrayBuffer ${value.byteLength} bytes]`, budget);
  if (ArrayBuffer.isView(value)) {
    return budgetedString(`[${value.constructor.name} ${value.byteLength} bytes]`, budget);
  }
  if (value instanceof Map) return budgetedString(`[Map ${value.size} entries]`, budget);
  if (value instanceof Set) return budgetedString(`[Set ${value.size} entries]`, budget);
  if (depth >= MAX_CONTEXT_DEPTH) return "[TRUNCATED]";
  if (typeof value !== "object") return budgetedString(String(value), budget);
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) {
    const result = [];
    for (const item of value.slice(0, MAX_ARRAY_ITEMS)) {
      if (budget.remaining <= 0) break;
      result.push(sanitizeValue(item, key, depth + 1, seen, budget));
    }
    seen.delete(value);
    return result;
  }
  const result = Object.create(null);
  for (const [entryKey, entryValue] of Object.entries(value).slice(0, MAX_CONTEXT_KEYS)) {
    if (budget.remaining <= 0) break;
    const safeKey = truncate(entryKey, 120);
    budget.remaining -= safeKey.length;
    result[safeKey] = sanitizeValue(entryValue, entryKey, depth + 1, seen, budget);
  }
  seen.delete(value);
  return result;
}

function safeStringify(value) {
  try {
    return JSON.stringify(sanitizeValue(
      value,
      "value",
      0,
      new WeakSet(),
      { remaining: MAX_CONTEXT_CHARACTERS }
    ));
  } catch {
    return String(value);
  }
}

function budgetedString(value, budget, maximum = MAX_MESSAGE_LENGTH) {
  const result = truncate(redactText(value), Math.max(1, Math.min(maximum, budget.remaining)));
  budget.remaining -= result.length;
  return result;
}

function redactText(value) {
  return truncate(value, MAX_STACK_LENGTH * 2)
    .replace(SENSITIVE_VALUE_PATTERN, "$1[REDACTED]")
    .replace(BEARER_VALUE_PATTERN, "$1[REDACTED]");
}

function truncate(value, maximum) {
  return value.length <= maximum ? value : `${value.slice(0, maximum)}...[truncated]`;
}

function createAppLogger(app, policy) {
  return new AppLogger(app, policy);
}

module.exports = { LOG_POLICY, createAppLogger };
