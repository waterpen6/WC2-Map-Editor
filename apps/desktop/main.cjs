const { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell } = require("electron");
const { existsSync, statSync } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { createAppLogger } = require("./app-logger.cjs");
const { desktopText } = require("./i18n.cjs");
const { createExportDirectoryStore } = require("./export-directory-store.cjs");
const { createEditableMapSourceService } = require("./editable-map-source.cjs");
const { createLogSettingsStore, validateLogSettings } = require("./log-settings-store.cjs");
const { MapEditorHandoffError, sendMapEditorHandoff } = require("./map-editor-handoff.cjs");
const { createSaveTargetRegistry } = require("./save-target-registry.cjs");
const { resolveUserDataDirectory } = require("./user-data-path.cjs");
const { beginAtomicFileWrite, writeAtomicFile } = require("./atomic-file-write.cjs");
const { installWindowCloseGuard } = require("./window-close-guard.cjs");
const { reclaimExportMemory } = require("./export-memory-reclaimer.cjs");

const TITLE_BAR_HEIGHT = 44;
const WINDOW_CONTROLS_BACKGROUND = "rgba(0, 0, 0, 0)";
const WINDOW_THEME_COLORS = Object.freeze({
  light: Object.freeze({ background: "#f1f2f2", symbols: "#111513" }),
  dark: Object.freeze({ background: "#101411", symbols: "#f2f5ed" })
});

const MAX_SAVE_BYTES = require("../../packages/archive-limits.json").maxArchiveBytes;
const appLogger = createAppLogger(app);
const saveTargets = createSaveTargetRegistry();
const editableMapSources = createEditableMapSourceService({ text: desktopText });
const mapHandoffReceipts = new Map();
const pendingFileWrites = new Map();
let mainWindow = null;
let closeGuard = null;

function clearMapHandoffsForOwner(ownerId) {
  mapHandoffReceipts.delete(ownerId);
}

async function clearPendingFileWritesForOwner(ownerId) {
  const writes = [...pendingFileWrites.entries()].filter(([, entry]) => entry.ownerId === ownerId);
  const errors = [];
  for (const [writeId, entry] of writes) {
    pendingFileWrites.delete(writeId);
    try { await entry.writer.abort(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "Unable to clean pending file writes");
}

function reuseLegacyUserDataIfPresent() {
  const currentPath = app.getPath("userData");
  const explicitPath = app.commandLine.getSwitchValue("user-data-dir");
  const resolvedPath = resolveUserDataDirectory(app.getPath("appData"), currentPath, undefined, undefined,
    explicitPath, app.isPackaged ? path.dirname(process.execPath) : "", (recovery) => {
      appLogger.info("app.user_data_path_recovered", "Existing user data selected after an invalid installation path", recovery);
    });
  if (!explicitPath && path.normalize(resolvedPath) === path.normalize(currentPath)) return;
  app.setPath("userData", resolvedPath);
  app.setPath("sessionData", resolvedPath);
}

function normalizeBytes(value, locale) {
  let bytes;
  if (Buffer.isBuffer(value)) bytes = value;
  else if (value instanceof ArrayBuffer) bytes = Buffer.from(value);
  else if (ArrayBuffer.isView(value)) bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  else if (value && value.type === "Buffer" && Array.isArray(value.data)) bytes = Buffer.from(value.data);
  else throw new Error(desktopText(locale, "error.invalidFileContent"));
  if (bytes.byteLength > MAX_SAVE_BYTES) throw new Error(desktopText(locale, "error.saveLimit"));
  return bytes;
}

function getAppMemoryUsage(rendererPid) {
  const metrics = app.getAppMetrics();
  const renderer = metrics.find((metric) => metric.pid === rendererPid);
  const workingSetKilobytes = metrics.reduce((total, metric) => (
    total + Math.max(0, Number(metric.memory?.workingSetSize) || 0)
  ), 0);
  const privateKilobytes = metrics.reduce((total, metric) => (
    total + Math.max(0, Number(metric.memory?.privateBytes) || 0)
  ), 0);
  return {
    workingSetBytes: workingSetKilobytes * 1024,
    privateBytes: privateKilobytes * 1024,
    systemTotalBytes: os.totalmem(),
    availableProcessors: os.availableParallelism(),
    systemFreeBytes: os.freemem(),
    rendererBytes: renderer ? Math.max(renderer.memory?.workingSetSize || 0, renderer.memory?.privateBytes || 0) * 1024 : null,
    processCount: metrics.length,
    processes: metrics.map((metric) => ({
      type: metric.type,
      workingSetBytes: Math.max(0, Number(metric.memory?.workingSetSize) || 0) * 1024,
      privateBytes: Math.max(0, Number(metric.memory?.privateBytes) || 0) * 1024
    }))
  };
}

function installationFingerprint() {
  try {
    const executablePath = path.resolve(process.execPath);
    const stats = statSync(executablePath);
    return createHash("sha256")
      .update([
        executablePath,
        stats.size,
        Math.trunc(stats.birthtimeMs),
        Math.trunc(stats.ctimeMs),
        app.getVersion()
      ].join(":"))
      .digest("hex")
      .slice(0, 24);
  } catch {
    return createHash("sha256")
      .update(`${app.getAppPath()}:${app.getVersion()}`)
      .digest("hex")
      .slice(0, 24);
  }
}

function isLocalDevUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch {
    return false;
  }
}

function secureWebContents(window, logger) {
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, target) => {
    if (target !== window.webContents.getURL()) event.preventDefault();
  });
  window.webContents.on("console-message", (details, legacyLevel, legacyMessage, legacyLine, legacySourceId) => {
    const level = details?.level ?? (["debug", "info", "warn", "error"][legacyLevel] || "info");
    if (level !== "warning" && level !== "warn" && level !== "error") return;
    logger.write(level === "error" ? "error" : "warn", "renderer.console", details?.message ?? legacyMessage, {
      rendererId: window.webContents.id,
      lineNumber: details?.lineNumber ?? legacyLine,
      sourceId: details?.sourceId ?? legacySourceId
    }, "renderer");
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    const ownerId = window.webContents.id;
    saveTargets.clearOwner(ownerId);
    clearMapHandoffsForOwner(ownerId);
    const cleanup = Promise.allSettled([
      clearPendingFileWritesForOwner(ownerId),
      editableMapSources.clearOwner(ownerId)
    ]).then((results) => {
      for (const result of results) {
        if (result.status === "rejected") logger.error("renderer.cleanup_failed", result.reason, { rendererId: ownerId });
      }
    });
    const context = {
      rendererId: window.webContents.id,
      reason: details.reason,
      exitCode: details.exitCode
    };
    if (details.reason === "clean-exit") {
      logger.info("renderer.process_stopped", "Renderer process stopped", context, "renderer");
    } else {
      logger.error("renderer.process_gone", new Error(`Renderer process exited: ${details.reason}`), context, "renderer");
      const locale = app.getLocale().startsWith("zh") ? "zh-CN" : "en-US";
      void dialog.showMessageBox(window, {
        type: "error",
        title: desktopText(locale, "desktop.rendererCrashed"),
        message: desktopText(locale, "desktop.rendererCrashed"),
        detail: desktopText(locale, "desktop.rendererRecoveryDetail"),
        buttons: [desktopText(locale, "desktop.reloadWindow"), desktopText(locale, "desktop.closeWindow")],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      }).then(async ({ response }) => {
        await cleanup;
        if (window.isDestroyed()) return;
        if (response === 0) window.webContents.reload();
        else window.close();
      }).catch(error => logger.error("renderer.recovery_failed", error, context));
    }
  });
  window.on("unresponsive", () => {
    logger.warn("renderer.unresponsive", "Application window became unresponsive", {
      rendererId: window.webContents.id
    }, "renderer");
  });
  window.on("responsive", () => {
    logger.info("renderer.responsive", "Application window became responsive", {
      rendererId: window.webContents.id
    }, "renderer");
  });
}

function applyWindowTheme(window, theme) {
  const normalizedTheme = theme === "light" ? "light" : "dark";
  const colors = WINDOW_THEME_COLORS[normalizedTheme];
  nativeTheme.themeSource = normalizedTheme;
  if (!window || window.isDestroyed()) return;
  window.setBackgroundColor(colors.background);
  window.setTitleBarOverlay({
    color: WINDOW_CONTROLS_BACKGROUND,
    symbolColor: colors.symbols,
    height: TITLE_BAR_HEIGHT
  });
}

function createWindow(logger) {
  const initialColors = WINDOW_THEME_COLORS.light;
  mainWindow = new BrowserWindow({
    title: desktopText("zh-CN", "app.officialName"),
    width: 1540,
    height: 960,
    minWidth: 980,
    minHeight: 680,
    icon: path.join(__dirname, "build", "icon.ico"),
    backgroundColor: initialColors.background,
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: WINDOW_CONTROLS_BACKGROUND,
      symbolColor: initialColors.symbols,
      height: TITLE_BAR_HEIGHT
    },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false
    }
  });
  closeGuard = installWindowCloseGuard(mainWindow, ipcMain);
  const ownerId = mainWindow.webContents.id;
  mainWindow.webContents.once("destroyed", () => {
    logger.info("window.destroyed", "Application window was destroyed", { rendererId: ownerId });
    saveTargets.clearOwner(ownerId);
    clearMapHandoffsForOwner(ownerId);
    void clearPendingFileWritesForOwner(ownerId).catch(error => logger.error("file.cleanup_failed", error, { rendererId: ownerId }));
    void editableMapSources.clearOwner(ownerId);
  });
  mainWindow.removeMenu();
  secureWebContents(mainWindow, logger);
  mainWindow.once("ready-to-show", () => {
    logger.info("window.ready", "Application window is ready", { rendererId: ownerId });
    mainWindow.show();
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const load = devUrl && isLocalDevUrl(devUrl)
    ? mainWindow.loadURL(devUrl)
    : mainWindow.loadFile(path.join(__dirname, "..", "..", "dist", "web", "index.html"));
  void load.catch((error) => logger.error("window.load_failed", error, { rendererId: ownerId }));
  logger.info("window.created", "Application window created", {
    rendererId: ownerId,
    developmentServer: Boolean(devUrl && isLocalDevUrl(devUrl))
  });
}

function safeFilters(value, locale) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).map((filter) => ({
    name: String(filter?.name || desktopText(locale, "desktop.file")).slice(0, 80),
    extensions: Array.isArray(filter?.extensions)
      ? filter.extensions.map((extension) => String(extension).replace(/[^a-zA-Z0-9]/g, "")).filter(Boolean).slice(0, 12)
      : []
  }));
}

function parentWindowForSender(sender) {
  return BrowserWindow.fromWebContents(sender) ?? mainWindow;
}

function showSaveDialogForSender(sender, body, locale, defaultDirectory = null) {
  const defaultFileName = path.basename(String(body.defaultPath || "wc2-map-package.zip"));
  const options = {
    title: String(body.title || desktopText(locale, "desktop.saveFile")).slice(0, 100),
    defaultPath: defaultDirectory ? path.join(defaultDirectory, defaultFileName) : defaultFileName,
    filters: safeFilters(body.filters, locale)
  };
  const parentWindow = parentWindowForSender(sender);
  return parentWindow
    ? dialog.showSaveDialog(parentWindow, options)
    : dialog.showSaveDialog(options);
}

function showOpenDialogForSender(sender, options) {
  const parentWindow = parentWindowForSender(sender);
  return parentWindow
    ? dialog.showOpenDialog(parentWindow, options)
    : dialog.showOpenDialog(options);
}

function requestedLogSettings(body, directory, locale) {
  try {
    return validateLogSettings({
      directory,
      maxFileBytes: Number(body.maxFileBytes),
      maxFiles: Number(body.maxFiles),
      maxTotalBytes: Number(body.maxTotalBytes),
      maxAgeDays: Number(body.maxAgeDays)
    });
  } catch {
    throw new Error(desktopText(locale, "error.logSettingsInvalid"));
  }
}

async function persistLogSettings(store, logger, nextSettings) {
  const previousSettings = await store.get();
  await logger.reconfigure(nextSettings);
  try {
    await store.set(nextSettings);
  } catch (error) {
    await logger.reconfigure(previousSettings).catch(() => undefined);
    throw error;
  }
  return logger.getStatus();
}

function registerIpc(exportDirectories, logSettings, logger) {
  require('./native-export.cjs').registerNativeExport({
    getWindow: () => mainWindow, logger, reclaimMemory: reclaimExportMemory,
    devUrl: process.env.VITE_DEV_SERVER_URL && isLocalDevUrl(process.env.VITE_DEV_SERVER_URL)
      ? process.env.VITE_DEV_SERVER_URL : null
  });
  const { calculateImagePreview, cancelImagePreview } = require('./image-preview.cjs');
  ipcMain.handle('image-decode:calculate', async (event, id, data) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid image decoder sender');
    const owner = `decode:${event.sender.id}:${id}`;
    const cancel = () => cancelImagePreview(owner, id);
    event.sender.once('destroyed', cancel);
    try { return await calculateImagePreview(owner, id, data); }
    finally { event.sender.removeListener('destroyed', cancel); }
  });
  ipcMain.handle('image-decode:cancel', (event, id) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid image decoder sender');
    return cancelImagePreview(`decode:${event.sender.id}:${id}`, id);
  });
  ipcMain.handle('map-topology:calculate', async (event, id, data) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid topology sender');
    const owner = `topology:${event.sender.id}`;
    const cancel = () => cancelImagePreview(owner, id);
    event.sender.once('destroyed', cancel);
    try { return await calculateImagePreview(owner, id, data); }
    finally { event.sender.removeListener('destroyed', cancel); }
  });
  ipcMain.handle('map-topology:cancel', (event, id) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid topology sender');
    return cancelImagePreview(`topology:${event.sender.id}`, id);
  });
  ipcMain.handle('image-preview:calculate', async (event, id, data) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid image preview sender');
    const cancel = () => cancelImagePreview(event.sender.id, id);
    event.sender.once('destroyed', cancel);
    try { return await calculateImagePreview(event.sender.id, id, data); }
    finally { event.sender.removeListener('destroyed', cancel); }
  });
  ipcMain.handle('image-preview:cancel', (event, id) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid image preview sender');
    return cancelImagePreview(event.sender.id, id);
  });
  const handle = (channel, listener) => ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await listener(event, ...args);
    } catch (error) {
      logger.error("ipc.failed", error, { channel, rendererId: event.sender.id });
      throw error;
    }
  });

  ipcMain.on("app:set-native-theme", (event, value) => {
    const theme = value === "light" ? "light" : "dark";
    const window = BrowserWindow.fromWebContents(event.sender);
    applyWindowTheme(window, theme);
  });

  ipcMain.on("logs:write", (event, body = {}) => {
    const level = body.level === "debug" || body.level === "warn" || body.level === "error"
      ? body.level
      : "info";
    const context = body.context && typeof body.context === "object" && !Array.isArray(body.context)
      ? body.context
      : {};
    logger.write(level, body.event, body.message, { ...context, rendererId: event.sender.id }, "renderer");
  });

  handle("logs:get-status", () => logger.getStatus());

  handle("logs:update-settings", async (_event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const current = await logSettings.get();
    const next = requestedLogSettings(body, current.directory, locale);
    try {
      return await persistLogSettings(logSettings, logger, next);
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) {
        throw new Error(desktopText(locale, "error.logSettingsInvalid"));
      }
      throw new Error(desktopText(locale, "error.logSettingsPersist"));
    }
  });

  handle("logs:choose-directory", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const current = await logSettings.get();
    const status = await logger.getStatus();
    const result = await showOpenDialogForSender(event.sender, {
      title: desktopText(locale, "desktop.chooseLogDirectory"),
      defaultPath: current.directory ?? status.directory,
      properties: ["openDirectory", "createDirectory"]
    });
    const selectedDirectory = result.canceled ? null : result.filePaths[0];
    if (!selectedDirectory) return null;
    const next = requestedLogSettings(body, selectedDirectory, locale);
    try {
      return await persistLogSettings(logSettings, logger, next);
    } catch {
      throw new Error(desktopText(locale, "error.logDirectoryChange"));
    }
  });

  handle("logs:reset-directory", async (_event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const next = requestedLogSettings(body, null, locale);
    try {
      return await persistLogSettings(logSettings, logger, next);
    } catch {
      throw new Error(desktopText(locale, "error.logDirectoryChange"));
    }
  });

  handle("logs:reveal-directory", async (_event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const status = await logger.getStatus();
    const errorMessage = await shell.openPath(status.directory);
    if (errorMessage) throw new Error(desktopText(locale, "error.logDirectoryOpen"));
    logger.info("logs.directory_opened", "Log directory opened");
    return true;
  });

  handle("logs:export-range", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const startMs = Date.parse(String(body.startTime || ""));
    const endMs = Date.parse(String(body.endTime || ""));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      throw new Error(desktopText(locale, "error.logRangeInvalid"));
    }
    if (startMs > endMs) throw new Error(desktopText(locale, "error.logRangeOrder"));
    const startLabel = logExportTimeLabel(startMs);
    const endLabel = logExportTimeLabel(endMs);
    const result = await showSaveDialogForSender(event.sender, {
      title: desktopText(locale, "desktop.exportLogs"),
      defaultPath: `wc2-map-editor-logs-${startLabel}-${endLabel}.log`,
      filters: [{ name: desktopText(locale, "desktop.logFile"), extensions: ["log"] }]
    }, locale, await exportDirectories.get());
    if (result.canceled || !result.filePath) return null;
    try {
      return await logger.exportRange(
        result.filePath,
        new Date(startMs).toISOString(),
        new Date(endMs).toISOString()
      );
    } catch (error) {
      if (error?.code === "MANAGED_LOG_DESTINATION") {
        throw new Error(desktopText(locale, "error.logExportManagedFile"));
      }
      throw error;
    }
  });

  handle("app:get-memory-usage", (event) => getAppMemoryUsage(event.sender.getOSProcessId()));
  handle("app:reclaim-export-memory", async (event, pressure) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof pressure !== "boolean") throw new Error("Invalid export memory request");
    await reclaimExportMemory(event.sender, pressure);
  });
  handle("app:get-info", () => ({
    version: app.getVersion(),
    semanticVersion: app.getVersion(),
    installationId: installationFingerprint()
  }));


  handle("dialog:save-file", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const result = await showSaveDialogForSender(event.sender, body, locale);
    if (result.canceled || !result.filePath) return null;
    await writeAtomicFile(result.filePath, normalizeBytes(body.data, locale), fs, locale);
    return result.filePath;
  });

  handle("dialog:choose-save-file", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const result = await showSaveDialogForSender(event.sender, body, locale, await exportDirectories.get());
    if (result.canceled || !result.filePath) return null;
    const persistedDirectory = await exportDirectories.set(path.dirname(result.filePath));
    if (!persistedDirectory) throw new Error(desktopText(locale, "error.exportDirectoryPersist"));
    return {
      token: saveTargets.registerTarget(
        event.sender.id,
        result.filePath,
        desktopText(locale, "error.saveTokenAllocation")
      ),
      filePath: result.filePath
    };
  });
  handle("dialog:open-map-project", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const selectionKind = body.selectionKind === "directory" ? "directory" : "file";
    const result = await showOpenDialogForSender(event.sender, selectionKind === "directory" ? {
      title: desktopText(locale, "desktop.openProjectDirectory"),
      properties: ["openDirectory"]
    } : {
      title: desktopText(locale, "desktop.openProject"),
      defaultPath: await exportDirectories.get() ?? undefined,
      filters: [{
        name: desktopText(locale, "desktop.openableProject"),
        extensions: ["wc2map", "zip", "gradle", "kts", "xml"]
      }],
      properties: ["openFile"]
    });
    const selectedPath = result.canceled ? null : result.filePaths[0];
    if (!selectedPath) return null;
    const started = performance.now();
    logger.info('project.file_selected', 'Project selected in system dialog', { rendererId: event.sender.id, selectionKind });
    const opened = await editableMapSources.openProject(event.sender.id, selectedPath, locale);
    logger.info('project.source_read', 'Project source read and classified', {
      rendererId: event.sender.id, durationMs: Math.round(performance.now() - started),
      mode: opened.mode, archiveBytes: opened.archive?.byteLength ?? 0
    });
    return opened;
  });

  handle("file:begin-editable-map-write", (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    return editableMapSources.beginWrite(event.sender.id, String(body.token || ""), locale);
  });

  handle("file:write-editable-map-chunk", (event, body = {}) => (
    editableMapSources.writeChunk(
      event.sender.id,
      String(body.writeId || ""),
      normalizeBytes(body.data, body.locale === "en-US" ? "en-US" : "zh-CN")
    )
  ));

  handle("file:finish-editable-map-write", async (event, writeIdValue) => {
    const result = await editableMapSources.finishWrite(event.sender.id, String(writeIdValue || ""));
    const allocationMessage = desktopText("zh-CN", "error.saveTokenAllocation");
    return {
      ...result,
      revealToken: saveTargets.registerReveal(event.sender.id, result.filePath, allocationMessage),
      backupRevealToken: saveTargets.registerReveal(event.sender.id, result.backupPath, allocationMessage)
    };
  });

  handle("file:abort-editable-map-write", (event, writeIdValue) => (
    editableMapSources.abortWrite(event.sender.id, String(writeIdValue || ""))
  ));

  handle("file:release-editable-map-source", (event, token) => (
    editableMapSources.release(event.sender.id, String(token || ""))
  ));

  handle("file:inspect-editable-map-source", (event, body = {}) =>
    editableMapSources.inspectSource(event.sender.id, String(body.token || ""), body.locale === "en-US" ? "en-US" : "zh-CN"));
  handle("file:reload-editable-map-source", (event, body = {}) =>
    editableMapSources.reloadSource(event.sender.id, String(body.token || ""), body.locale === "en-US" ? "en-US" : "zh-CN"));

  handle("file:write-chosen", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const filePath = saveTargets.consumeTarget(event.sender.id, String(body.token || ""));
    if (!filePath) throw new Error(desktopText(locale, "error.saveTargetExpired"));
    await writeAtomicFile(filePath, normalizeBytes(body.data, locale), fs, locale);
    return {
      filePath,
      revealToken: saveTargets.registerReveal(
        event.sender.id,
        filePath,
        desktopText(locale, "error.saveTokenAllocation")
      )
    };
  });

  handle("file:begin-chosen-write", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const filePath = saveTargets.consumeTarget(event.sender.id, String(body.token || ""));
    if (!filePath) throw new Error(desktopText(locale, "error.saveTargetExpired"));
    const writer = await beginAtomicFileWrite(filePath, fs, locale);
    if (event.sender.isDestroyed()) {
      await writer.abort();
      throw new Error(desktopText(locale, "error.saveTargetExpired"));
    }
    const writeId = randomUUID();
    pendingFileWrites.set(writeId, {
      ownerId: event.sender.id,
      filePath,
      writer,
      bytesWritten: 0,
      locale
    });
    return writeId;
  });

  handle("file:write-chosen-chunk", async (event, body = {}) => {
    const writeId = String(body.writeId || "");
    const pendingWrite = pendingFileWrites.get(writeId);
    if (!pendingWrite || pendingWrite.ownerId !== event.sender.id) {
      throw new Error(desktopText("zh-CN", "error.saveTargetExpired"));
    }
    const bytes = normalizeBytes(body.data, pendingWrite.locale);
    if (pendingWrite.bytesWritten + bytes.byteLength > MAX_SAVE_BYTES) {
      throw new Error(desktopText(pendingWrite.locale, "error.saveLimit"));
    }
    
    pendingWrite.bytesWritten += bytes.byteLength;
    return pendingWrite.writer.write(bytes);
  });

  handle("file:finish-chosen-write", async (event, writeIdValue) => {
    const writeId = String(writeIdValue || "");
    const pendingWrite = pendingFileWrites.get(writeId);
    if (!pendingWrite || pendingWrite.ownerId !== event.sender.id) {
      throw new Error(desktopText("zh-CN", "error.saveTargetExpired"));
    }
    pendingFileWrites.delete(writeId);
    await pendingWrite.writer.finish();
    return {
      filePath: pendingWrite.filePath,
      revealToken: saveTargets.registerReveal(
        event.sender.id,
        pendingWrite.filePath,
        desktopText(pendingWrite.locale, "error.saveTokenAllocation")
      )
    };
  });

  handle("file:abort-chosen-write", async (event, writeIdValue) => {
    const writeId = String(writeIdValue || "");
    const pendingWrite = pendingFileWrites.get(writeId);
    if (!pendingWrite || pendingWrite.ownerId !== event.sender.id) return false;
    pendingFileWrites.delete(writeId);
    await pendingWrite.writer.abort();
    return true;
  });

  handle("file:discard-chosen", (event, token) => (
    saveTargets.discardTarget(event.sender.id, String(token || ""))
  ));

  handle("file:reveal-saved", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const filePath = saveTargets.resolveReveal(event.sender.id, String(body.token || ""));
    if (!filePath) throw new Error(desktopText(locale, "error.savedFileUnavailable"));
    try {
      await fs.access(filePath);
      shell.showItemInFolder(filePath);
    } catch {
      throw new Error(desktopText(locale, "error.savedFileUnavailable"));
    }
    return true;
  });

  handle("file:handoff-map-package", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const token = String(body.token || "");
    const filePath = saveTargets.resolveReveal(event.sender.id, token);
    if (!filePath) throw new Error(desktopText(locale, "error.savedFileUnavailable"));
    try {
      let ownerReceipts = mapHandoffReceipts.get(event.sender.id);
      if (!ownerReceipts) {
        ownerReceipts = new Map();
        mapHandoffReceipts.set(event.sender.id, ownerReceipts);
      }
      const handoff = await sendMapEditorHandoff(
        filePath,
        (uri) => shell.openExternal(uri),
        ownerReceipts.get(token) ?? null
      );
      ownerReceipts.set(token, handoff);
      return handoff;
    } catch (error) {
      const key = error instanceof MapEditorHandoffError ? error.code : "error.handoffLaunch";
      throw new Error(desktopText(locale, key));
    }
  });

  handle("settings:get-export-directory", () => exportDirectories.get());

  handle("settings:choose-export-directory", async (event, body = {}) => {
    const locale = body.locale === "en-US" ? "en-US" : "zh-CN";
    const currentDirectory = await exportDirectories.get();
    const result = await showOpenDialogForSender(event.sender, {
      title: desktopText(locale, "desktop.chooseExportDirectory"),
      ...(currentDirectory ? { defaultPath: currentDirectory } : {}),
      properties: ["openDirectory"]
    });
    const selectedDirectory = result.canceled ? null : result.filePaths[0];
    if (!selectedDirectory) return null;
    const persistedDirectory = await exportDirectories.set(selectedDirectory);
    if (!persistedDirectory) throw new Error(desktopText(locale, "error.exportDirectoryPersist"));
    return persistedDirectory;
  });
}

function logExportTimeLabel(value) {
  const date = new Date(value);
  const datePart = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0"))
    .join("");
  const timePart = [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, "0")).join("");
  return `${datePart}-${timePart}`;
}

function installProcessLogging(logger) {
  process.on("uncaughtExceptionMonitor", (error, origin) => {
    logger.critical("process.uncaught_exception", error, { origin });
  });
  app.on("child-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") {
      logger.info("process.child_stopped", "Child process stopped", details);
    } else {
      logger.error("process.child_gone", new Error(`Child process exited: ${details.reason}`), details);
    }
  });
}

installProcessLogging(appLogger);

let userDataReady = false;
async function startDesktop() {
  
  reuseLegacyUserDataIfPresent();
  userDataReady = true;
  await app.whenReady();
  app.setName(desktopText("zh-CN", "app.officialName"));
  app.setAppUserModelId("com.wc2.mapeditor");
  const logSettings = createLogSettingsStore(path.join(app.getPath("userData"), "log-settings.json"));
  appLogger.setInitialSettings(await logSettings.get());
  await appLogger.initialize();
  appLogger.info("app.started", "Application started", {
    packaged: app.isPackaged,
    userDataPath: app.getPath("userData"),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome
  });
  const exportDirectories = createExportDirectoryStore(path.join(app.getPath("userData"), "export-settings.json"));
  const fontPermissions = new Set(["local-fonts", "local-fonts-access"]);
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => fontPermissions.has(permission));
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => callback(fontPermissions.has(permission)));
  registerIpc(exportDirectories, logSettings, appLogger);
  createWindow(appLogger);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(appLogger);
  });
}

void startDesktop().catch((error) => {
  appLogger.error("app.start_failed", error);
  const nextStep = userDataReady
    ? "请重新打开编辑器；若仍然失败，请将日志提供给开发者排查。"
    : error.code === "EACCES" || error.code === "EPERM"
      ? `请恢复当前账户对以下目录的访问权限后重新打开：\n${error.path || app.getPath("userData")}`
      : "请确认原用户数据目录所在磁盘可用；若目录已移动，请将原目录放回原位置，或使用 --user-data-dir 指向原目录后重新打开。记录损坏时请将该记录及日志提供给开发者处理。";
  try {
    dialog.showErrorBox("地图编辑器启动失败", `${error.message}\n\n${nextStep}`);
  } finally {
    void appLogger.flush().catch(() => undefined).finally(() => app.quit());
  }
});

let quitAfterLogFlush = false;
app.on("before-quit", (event) => {
  if (quitAfterLogFlush) return;
  event.preventDefault();
  appLogger.info("app.stopping", "Application is stopping");
  void appLogger.flush().catch(() => undefined).finally(() => {
    quitAfterLogFlush = true;
    app.quit();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
