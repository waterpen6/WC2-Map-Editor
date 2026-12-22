const { contextBridge, ipcRenderer } = require("electron");

ipcRenderer.on('native-export:port', (event, data) => {
  window.postMessage({ type: 'wc2-native-export-port', id: data.id }, '*', event.ports);
});
ipcRenderer.on('native-export:error', (_event, data) => {
  window.postMessage({ type: 'wc2-native-export-error', ...data }, '*');
});

contextBridge.exposeInMainWorld("wc2Desktop", Object.freeze({
  openNativeExport: id => ipcRenderer.invoke('native-export:open', id),
  closeNativeExport: id => ipcRenderer.invoke('native-export:close', id),
  calculateImagePreview: (id, data) => ipcRenderer.invoke('image-preview:calculate', id, data),
  decodeImagePixels: (id, data) => ipcRenderer.invoke('image-decode:calculate', id, data),
  cancelImageDecode: id => ipcRenderer.invoke('image-decode:cancel', id),
  cancelImagePreview: (id) => ipcRenderer.invoke('image-preview:cancel', id),
  calculateMapTopology: (id, data) => ipcRenderer.invoke('map-topology:calculate', id, data),
  cancelMapTopology: (id) => ipcRenderer.invoke('map-topology:cancel', id),
  onCloseRequested: (callback) => {
    const listener = async (_event, requestId) => {
      let saved = false;
      try {
        saved = await callback() === true;
      } catch (error) {
        console.error("Unable to save before closing", error);
      }
      ipcRenderer.send("app:close-result", requestId, saved);
    };
    ipcRenderer.on("app:prepare-close", listener);
    ipcRenderer.send("app:close-guard", true);
    return () => {
      ipcRenderer.removeListener("app:prepare-close", listener);
      ipcRenderer.send("app:close-guard", false);
    };
  },
  getAppInfo: () => ipcRenderer.invoke("app:get-info"),
  getMemoryUsage: () => ipcRenderer.invoke("app:get-memory-usage"),
  reclaimExportMemory: (pressure) => ipcRenderer.invoke("app:reclaim-export-memory", pressure),
  setNativeTheme: (theme) => ipcRenderer.send("app:set-native-theme", theme),
  writeLog: (body) => ipcRenderer.send("logs:write", body),
  getLogStatus: () => ipcRenderer.invoke("logs:get-status"),
  updateLogSettings: (body) => ipcRenderer.invoke("logs:update-settings", body),
  chooseLogDirectory: (body) => ipcRenderer.invoke("logs:choose-directory", body),
  resetLogDirectory: (body) => ipcRenderer.invoke("logs:reset-directory", body),
  revealLogDirectory: (body) => ipcRenderer.invoke("logs:reveal-directory", body),
  exportLogs: (body) => ipcRenderer.invoke("logs:export-range", body),
  saveFile: (body) => ipcRenderer.invoke("dialog:save-file", body),
  chooseSaveFile: (body) => ipcRenderer.invoke("dialog:choose-save-file", body),
  openMapProject: (body) => ipcRenderer.invoke("dialog:open-map-project", body),
  beginEditableMapWrite: (body) => ipcRenderer.invoke("file:begin-editable-map-write", body),
  writeEditableMapChunk: (body) => ipcRenderer.invoke("file:write-editable-map-chunk", body),
  finishEditableMapWrite: (writeId) => ipcRenderer.invoke("file:finish-editable-map-write", writeId),
  abortEditableMapWrite: (writeId) => ipcRenderer.invoke("file:abort-editable-map-write", writeId),
  releaseEditableMapSource: (token) => ipcRenderer.invoke("file:release-editable-map-source", token),
  inspectEditableMapSource: (body) => ipcRenderer.invoke("file:inspect-editable-map-source", body),
  reloadEditableMapSource: (body) => ipcRenderer.invoke("file:reload-editable-map-source", body),
  writeChosenFile: (body) => ipcRenderer.invoke("file:write-chosen", body),
  beginChosenFileWrite: (body) => ipcRenderer.invoke("file:begin-chosen-write", body),
  writeChosenFileChunk: (body) => ipcRenderer.invoke("file:write-chosen-chunk", body),
  finishChosenFileWrite: (writeId) => ipcRenderer.invoke("file:finish-chosen-write", writeId),
  abortChosenFileWrite: (writeId) => ipcRenderer.invoke("file:abort-chosen-write", writeId),
  discardChosenFile: (token) => ipcRenderer.invoke("file:discard-chosen", token),
  revealSavedFile: (body) => ipcRenderer.invoke("file:reveal-saved", body),
  handoffMapPackage: (body) => ipcRenderer.invoke("file:handoff-map-package", body),
  getExportDirectory: () => ipcRenderer.invoke("settings:get-export-directory"),
  chooseExportDirectory: (body) => ipcRenderer.invoke("settings:choose-export-directory", body)
}));
